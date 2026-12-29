import { verifyInfo } from './work.js';
import { act } from './bridge.js';
import { element, para, section, row, btn, field, actions, rule, dateStamp, span, toast } from './dom.js';
import {
  stateLabel,
  scheduled,
  needed,
  effortLabels,
  modelProfiles,
  defaultModel,
} from '../shared/labels.mjs';

export async function worklineDialog(ui, p, { add, small, title }) {
  const { state, showPanel, closePanel, ask, refresh, back, sid } = ui;
  const { name, args: a } = p;
  const space = sid();
  const line = state.lines.find(x => x.id === a.id);
  const selected = state.pinned;
  const execute = async (action, args) => {
    await act(action, { space, ...args });
    closePanel();
    await refresh();
  };
  if (name === 'handoff') {
    const j = a.job;
    const question = j.question;
    const answer = field('', question ? '补充必要信息' : '交接时需要补充的要求（可选）', 1600, 'textarea');
    title = question ? '回答问题' : '换任务接手';
    add(
      para(j.title, 'ink'),
      para(question || '先停止原任务，核对可保留的草稿。新的 ZCode 任务会接手原要求、验收条件和后续步骤。'),
      answer,
      para(
        question
          ? '确认后将补充要求交回原任务。会话无法恢复时会重新核对。请勿填写凭证。'
          : '新任务会等你确认后再执行。请勿填写凭证。',
      ),
      actions(
        btn('取消', null, back, 'flat'),
        btn(
          question ? '提交回答' : '确认交接',
          null,
          () =>
            execute('handoff', {
              space: j.space,
              id: j.id,
              rev: j.rev,
              scope: j.handoffScope,
              answer: answer.value,
            }),
          'primary',
        ),
      ),
    );
  } else if (name === 'decisions') {
    const jobs = state.jobs.filter(needed);
    if (!jobs.length) add(para('暂时没有要你决定的事。'));
    const group = (label, items) => {
      if (!items.length) return;
      add(section(label));
      for (const j of items) {
        const open = showPanel('detail', { id: j.id });
        const place = state.spaces.find(x => x.id === j.space)?.title;
        add(
          element(
            'div',
            'card',
            row('activity', j.title, place, open),
            j.state === 'waiting' ? verifyInfo(j, true) : para(j.note, 'ink'),
            ui.controls(j, true) || btn('查看详情', 'right', open),
          ),
        );
      }
    };
    group(
      '等你回答',
      jobs.filter(j => j.question || j.nativePrompt === 'question'),
    );
    group(
      '等你批准',
      jobs.filter(j => j.state === 'waiting' || (j.nativePrompt && j.nativePrompt !== 'question')),
    );
    group(
      '需要关注',
      jobs.filter(j => j.state !== 'waiting' && !j.question && !j.nativePrompt),
    );
  } else if (name === 'plans') {
    const jobs = state.jobs.filter(
      j =>
        ['reminder', 'routine', 'watch', 'schedule'].includes(j.kind) &&
        (scheduled(j) || j.state === 'waiting'),
    );
    add(para('在对话中说明时间、频率和工作范围即可安排。退出 ZCode 期间到期的任务，下次启动只补一次。'));
    for (const j of jobs) {
      const sub = [
        state.spaces.find(x => x.id === j.space)?.title,
        stateLabel(j),
        j.period,
        j.at ? dateStamp(j.at) : '',
      ]
        .filter(Boolean)
        .join(' · ');
      add(row('time', j.title, sub, showPanel('detail', { id: j.id })));
    }
    if (!jobs.length) add(para('还没有定时任务或跟进。'));
  } else if (name === 'lines') {
    small('plus', '新建事项', showPanel('editLine'));
    if (selected) add(btn('取消固定，自动归类', 'x', () => execute('pin', { id: '' })));
    for (const archived of [false, true]) {
      const items = state.lines.filter(x => !!x.archived === archived);
      if (!items.length) continue;
      if (archived) add(section('已归档'));
      for (const x of items) {
        const count = state.jobs.filter(
          j =>
            j.line === x.id &&
            j.space === space &&
            (j.tracking || ['running', 'queued', 'checking', 'waiting', 'blocked'].includes(j.state)),
        ).length;
        const sub = [count ? count + ' 项待处理' : '', x.objective || x.context || dateStamp(x.updatedAtMs)]
          .filter(Boolean)
          .join(' · ');
        add(row(x.id === selected ? 'check' : 'folder', x.name, sub, showPanel('line', { id: x.id })));
      }
    }
    if (!state.lines.length)
      add(para('交代工作后会自动归入事项。也可以先建一个，约定目标、项目和交付内容。'));
    add(
      actions(
        btn('新建事项', 'plus', showPanel('editLine'), 'pill'),
        btn('管理项目', 'folder', showPanel('project'), 'pill'),
      ),
    );
  } else if (name === 'line') {
    if (!line) return title;
    title = line.name;
    const detail = await act('lineDetail', { space, id: line.id });
    const pin = () => execute('pin', { id: selected === line.id ? '' : line.id });
    add(
      line.objective && para(line.objective, 'ink'),
      detail.context && para(detail.context),
      actions(
        !line.archived && btn(selected === line.id ? '取消固定' : '在这件事上继续', 'chat', pin, 'primary'),
        btn('编辑', 'edit', showPanel('editLine', { id: line.id }), 'pill'),
        detail.versions.length
          ? btn(
              '历史版本',
              null,
              showPanel('briefHistory', { id: line.id, versions: detail.versions }),
              'flat',
            )
          : null,
      ),
    );
    if (line.missing)
      add(para('有 ' + line.missing + ' 个项目已断开。重新关联目录，或编辑事项以更新范围。', 'alert'));
    if (detail.progress.length) {
      add(section('最新进展'));
      for (const item of detail.progress)
        add(
          row(
            'activity',
            item.title,
            stateLabel(item) + ' · ' + item.note,
            showPanel('detail', { id: item.id }),
          ),
        );
    }
    if (line.projects.length)
      add(section('关联项目'), para(line.projects.map(i => state.projects[i - 1]?.name).join('、')));
    if (detail.files.length) add(section('交付文件'), ...detail.files.map(ui.fileCard));
    const previous = detail.sessions.filter(x => !detail.progress.some(item => item.id === x.id));
    if (previous.length)
      add(
        section('工作记录'),
        ...previous.map(x => row('activity', x.title, stateLabel(x), showPanel('detail', { id: x.id }))),
      );
    add(
      rule(),
      btn(
        line.archived ? '恢复事项' : '归档事项',
        null,
        () => execute('archiveLine', { id: line.id, archived: !line.archived, rev: line.rev }),
        'flat',
      ),
    );
  } else if (name === 'briefHistory') {
    title = '简报历史版本';
    for (const v of a.versions)
      add(
        row(
          'file',
          '第 ' + v.rev + ' 版 · ' + v.size + ' 字',
          dateStamp(v.ts) + ' 存档',
          showPanel('briefVersion', { id: a.id, version: v.rev }),
        ),
      );
  } else if (name === 'briefVersion') {
    title = '简报 · 第 ' + a.version + ' 版';
    const saved = await act('briefVersion', { space, id: a.id, version: a.version });
    add(
      para(saved, 'ink'),
      actions(
        btn(
          '恢复此版',
          null,
          () =>
            ask(
              '恢复这版简报？',
              '当前简报将存为一个历史版本。项目、目标和任务保持原样。',
              () => execute('restoreBrief', { id: a.id, rev: line.rev, version: a.version, confirm: true }),
              '恢复此版',
            ),
          'primary',
        ),
      ),
    );
  } else if (name === 'moveDelivery') {
    add(
      para(
        a.job.session
          ? '只调整本次工作记录的归类。原生任务和项目位置保持不变，原对话不会加入记忆。'
          : '只调整本次交付和文件在事项里的归类。原对话、记忆和项目位置保持不变。',
      ),
    );
    for (const item of state.lines.filter(x => !x.archived && x.id !== a.job.line)) {
      add(
        row('folder', item.name, item.objective, () =>
          execute('moveDelivery', { id: item.id, rev: item.rev, job: a.job.id, jobRev: a.job.rev }),
        ),
      );
    }
  } else if (name === 'editLine') {
    title = line ? '编辑事项' : '新建事项';
    const nameField = field(line?.name, '事项名称', 60);
    const goal = field(line?.objective, '希望达成的目标', 500);
    const original = line?.long ? (await act('lineDetail', { space, id: line.id })).context : line?.context;
    const brief = field(original, '事项简报，例如格式、约束和验收条件', 32000, 'textarea');
    add(nameField, goal, brief);
    const choices = [];
    if (state.projects.length) {
      add(section('限定项目'), para('不勾选时可按要求选择已关联的项目。'));
      for (const project of state.projects) {
        const check = element('input');
        check.type = 'checkbox';
        check.checked = line?.projects.includes(project.index) || false;
        choices.push(check);
        const preview = element('div');
        const load = project.remote
          ? null
          : btn(
              '项目约定',
              'file',
              async () => {
                if (preview.childNodes.length) {
                  preview.replaceChildren();
                  return;
                }
                const rules = await act('projectRules', {
                  space,
                  index: project.index,
                  projectRevision: state.projectRevision,
                });
                const source = field(rules, '项目根目录 AGENTS.md', 65536, 'textarea');
                source.readOnly = true;
                const copy = () => {
                  const selected =
                    source.value.slice(source.selectionStart, source.selectionEnd) || source.value;
                  const next = [brief.value.trim(), selected.trim()].filter(Boolean).join('\n');
                  if (next.length > brief.maxLength)
                    return toast('简报最多 ' + brief.maxLength + ' 字，请先选中想保留的几行。');
                  brief.value = next;
                  check.checked = true;
                  preview.replaceChildren();
                  brief.focus();
                };
                preview.append(
                  para(
                    '读取的是本机 AGENTS.md。选中部分或保留全文，保存后简报会随相关工作发给模型。原文件后续改动不会自动同步。',
                  ),
                  source,
                  btn('加入简报', 'plus', copy),
                );
              },
              'linkButton',
            );
        add(
          element('div', 'row', element('label', 'main projectScope', check, span(project.name)), load),
          preview,
        );
      }
    }
    const save = () => {
      const projects = choices.flatMap((check, i) => (check.checked ? [i + 1] : []));
      const update = () =>
        execute('saveLine', {
          id: line?.id,
          rev: line?.rev,
          projectRevision: state.projectRevision,
          name: nameField.value,
          goal: goal.value,
          context: brief.value,
          projects,
        });
      if (
        line &&
        projects.length &&
        state.projects.some(
          project =>
            (!line.projects.length || line.projects.includes(project.index)) &&
            !projects.includes(project.index),
        )
      ) {
        return ask(
          '缩小事项范围',
          '已移出项目的待执行工作和定时跟进会停止，已交付文件将保留。',
          update,
          '保存范围',
        );
      }
      return update();
    };
    add(actions(btn('取消', null, back, 'flat'), btn('保存', null, save, 'primary')));
  } else if (name === 'catalog') {
    const items = (await act('catalog', { space })).filter(
      v => !p.args.project || (!v.remote && v.projectId === p.args.project),
    );
    if (!items.length) add(para('没有其他 ZCode 项目。也可以返回选择本地文件夹。'));
    for (const item of items) {
      const description = [item.remote ? '远程 · 仅读取' : '本机', item.online ? '' : '暂不可用', item.path]
        .filter(Boolean)
        .join(' · ');
      const select = () => execute('linkProject', { id: item.id });
      const choice = row(
        'folder',
        item.name,
        description,
        item.remote
          ? () =>
              ask(
                '关联远程项目',
                description +
                  '\n仅读取已在线的筛选文本。每次执行或安排跟进都需确认，交付到本机，不写回远端。',
                select,
                '关联',
              )
          : select,
      );
      choice.disabled = !item.online;
      choice.title = description;
      add(choice);
    }
  } else if (name === 'project') {
    add(para('只关联适合交给模型处理的项目。ZCode 在经过筛选的文本副本中工作，写回原件需另行确认。', 'ink'));
    for (const project of state.projects) {
      const drop = () =>
        ask(
          '断开 ' + project.name,
          '该项目中的后台任务和跟进将停止，已交付的文件会保留。',
          () => execute('disconnect', { index: project.index, projectRevision: state.projectRevision }),
          '断开',
          true,
        );
      add(
        element(
          'div',
          'row',
          element(
            'div',
            'main',
            span(project.name, 'label ell'),
            element('small', 'ell', '项目 ' + project.index + (project.remote ? ' · 远程只读' : '')),
          ),
          btn('断开项目', null, drop, 'danger'),
        ),
      );
    }
    add(
      actions(
        btn('从 ZCode 选择', 'folder', showPanel('catalog')),
        btn(
          state.projects.length ? '再关联一个项目' : '选择文件夹',
          'folder',
          () => execute('connect', { additional: true }),
          'primary',
        ),
      ),
    );
    if (state.projects.length > 1)
      add(para('在消息里写出项目名，或编辑事项并勾选项目。同一项目下的不同事项可在独立副本中并行。'));
  } else if (name === 'models') {
    if (!state.modelReady)
      add(
        para(
          '请在 Windows 用户环境变量里设置 OPENAI_API_KEY，然后从托盘退出并重启 ZCode。请勿把密钥发到聊天里。',
        ),
      );
    const { assistantModel, workerModel, assistantEffort, workerEffort } = state.settings;
    const assistant = field(assistantModel, '管家模型 ID', 75),
      task = field(workerModel, '任务模型 ID', 75);
    const choose = (name, values, current) => {
      const select = element('select');
      select.setAttribute('aria-label', name);
      for (const [key, label] of Object.entries(values)) select.add(new Option(label, key));
      select.value = current;
      return select;
    };
    const preset = choose(
      '模型预设',
      {
        ...Object.fromEntries(Object.entries(modelProfiles).map(([id, p]) => [id, p.name])),
        custom: '自定义',
      },
      state.modelPresetId || 'custom',
    );
    const chat = choose('管家推理强度', effortLabels, assistantEffort);
    const work = choose('任务推理强度', effortLabels, workerEffort);
    const pick = () => {
      const spec = modelProfiles[preset.value];
      if (!spec) return;
      assistant.value = task.value = defaultModel;
      chat.value = spec.assistantEffort;
      work.value = spec.workerEffort;
    };
    preset.onchange = pick;
    for (const input of [assistant, task, chat, work])
      input.oninput = () => {
        preset.value = 'custom';
      };
    const save = async () => {
      if (preset.value !== 'custom') return execute('modelPreset', { id: preset.value });
      await ui.updateSettings({
        assistantModel: assistant.value.trim(),
        workerModel: task.value.trim(),
        assistantEffort: chat.value,
        workerEffort: work.value,
      });
      closePanel();
    };
    const option = (label, control) => element('label', 'config', span(label), control);
    add(
      option('模型预设', preset),
      para('预设使用 ' + defaultModel + '。自定义时请填写当前 OpenAI 账户可用的 Responses 模型 ID。'),
      section('管家 · 对话与复核'),
      assistant,
      option('管家推理强度', chat),
      section('后台 ZCode · 新任务'),
      task,
      option('任务推理强度', work),
      para('自动档由管家和 ZCode 各自选择。更高强度可能更慢、用量更大。已派发的任务保留原有执行设置。'),
      actions(
        btn(
          '恢复默认',
          null,
          () => {
            preset.value = 'custom';
            assistant.value = task.value = defaultModel;
            chat.value = work.value = 'auto';
          },
          'flat',
        ),
        btn('保存', null, save, 'primary'),
      ),
    );
  }
  return title;
}
