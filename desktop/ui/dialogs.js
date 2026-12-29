import { worklineDialog } from './worklines.js';
import { sessionDialog } from './sessions.js';
import { storageDialog } from './storage.js';
import { extensions } from './extensions.js';
import { permissions } from '../shared/labels.mjs';
import { previewTable } from './format.js';
import { act } from './bridge.js';
import {
  setting,
  element,
  span,
  para,
  section,
  rule,
  group,
  actions,
  toast,
  safely,
  btn,
  icon,
  row,
  field,
  dateStamp,
  size,
} from './dom.js';
export async function dialogContents(ui, p, { add, go, small, title }) {
  const {
    state,
    sid,
    showPanel,
    closePanel,
    updateSettings,
    ask,
    refresh,
    back,
    renderPanel,
    hideRail,
    wide,
  } = ui;
  const { name, args: a } = p,
    s = state.settings;
  if (name === 'sessions') return sessionDialog(ui, p, add);
  if (name === 'extensions') return extensions(ui, a, add);
  if (name === 'storage') return storageDialog(ui, p, add);
  if (name === 'feedback') {
    const space = sid();
    const preview = await act('diagnostics', { space });
    add(
      section('本机诊断摘要'),
      element('pre', 'diagnostics', preview),
      para('仅含版本和任务统计，可自行复制。'),
      actions(
        btn('复制摘要', 'copy', async () => {
          await act('diagnostics', { space, preview });
          toast('已复制本机摘要。');
        }),
      ),
      rule(),
      section('向项目反馈'),
      para('反馈表单不会带上摘要或对话。提交后公开，请先检查隐私信息。'),
      actions(btn('打开 GitHub 反馈页', 'link', () => act('feedbackPage'), 'primary')),
    );
    return title;
  }
  if (name === 'tools') {
    const space = sid(),
      { mode, mobile, desktop, byDefault } = state.tools;
    const option = (label, current, choices) => {
      const input = element('select');
      input.setAttribute('aria-label', label);
      for (const [value, title] of Object.entries(choices)) input.add(new Option(title, value));
      input.value = current;
      add(element('label', 'config', span(label), input));
      return input;
    };
    add(section('当前对话'));
    const use = option('优先工具', mode, {
      inherit: '跟随默认',
      none: '不指定',
      'computer-use': '电脑操控',
      'browser-use': '网页操作',
    });
    const preview = option('电脑操控实况', desktop ? 'screen' : 'window', {
      window: '仅目标窗口',
      screen: '整个屏幕 · 逐次确认',
    });
    const layout = option('隔离网页预览', mobile ? 'mobile' : 'desktop', {
      desktop: '桌面 · 1050 × 780',
      mobile: '手机 · 390 × 844',
    });
    add(
      para(
        '发出 @computer-use 或 @browser-use 后，这段对话会记住你的选择。跨程序时可写「在第一个窗口点击预览，再到第二个窗口点击查找」。整屏实况仅在本机显示。',
      ),
      rule(),
      section('本机对话'),
    );
    const fallback = option('默认工具', byDefault ? 'computer' : 'off', {
      off: '不指定',
      computer: '电脑操控',
    });
    add(
      para('仅影响后续对话的工具选择。每次操作都需重新确认，不沿用之前的窗口、网址和授权。'),
      actions(
        btn('取消', null, back, 'flat'),
        btn(
          '保存',
          null,
          async () => {
            await act('tools', {
              space,
              mode: use.value,
              mobile: layout.value === 'mobile',
              desktop: preview.value === 'screen',
              byDefault: fallback.value === 'computer',
            });
            closePanel();
            await refresh();
          },
          'primary',
        ),
      ),
    );
    return title;
  }
  if (name === 'permission') {
    for (const [mode, [name, description]] of Object.entries(permissions)) {
      add(
        row(state.permission === mode ? 'check' : 'shield', name, description, async () => {
          await act('permission', { mode });
          closePanel();
          await refresh();
        }),
      );
    }
    add(
      rule(),
      para('仅影响小狐娘接下来的请求。网页操作、远程项目、运行测试、写回原件和私聊任务仍需在电脑上确认。'),
    );
    return title;
  }
  if (name === 'usage') {
    const records = await act('usage');
    const groups = new Map();
    for (const r of records) {
      const label = (r.role === 'worker' ? '后台 ZCode' : '管家与复核') + ' · ' + r.model;
      const total = groups.get(label) || { tokens: 0, calls: 0 };
      total.tokens += r.tokens;
      total.calls += r.calls;
      groups.set(label, total);
    }
    if (!groups.size) add(para('还没有调用用量记录。'));
    for (const [label, total] of groups)
      add(row('activity', label, total.calls + ' 次 · ' + total.tokens.toLocaleString() + ' tokens'));
    add(
      rule(),
      para('OpenAI API 按用量计费，处理消息和任务所需的记忆、附件与项目文本。对话和交付保存在本机。'),
      para('这里只统计已回报的用量，实际费用以服务商账单为准。'),
    );
    return title;
  }
  if (name === 'skills') {
    const items = await act('skills', { space: sid() });
    add(row('code', '@zcode', '查看左侧任务，或给原任务补充要求', showPanel('sessions')));
    add(para('只在本次消息中使用。已启用的 ZCode 文本技能会随请求发给模型，不能自动授权执行。'));
    for (const item of items)
      add(
        row('file', '@' + item.name, [item.scope, item.description].filter(Boolean).join(' · '), () =>
          ui.useSkill(item.name),
        ),
      );
    if (items.length === 2) add(para('在 ZCode 中启用技能，或关联带 .zcode/skills 的项目。'));
    return title;
  }
  if (name === 'remote') {
    const r = state.remote;
    const pair = async mode => {
      await act('pairing', { mode, space: sid(), id: r.id, confirm: mode === 'grant' });
      if (mode !== 'open') closePanel();
      await refresh();
    };
    add(
      para(
        '复用 ZCode 已绑定的微信、飞书、Lark 或 Telegram 机器人，仅接受所有者私聊。请先在 ZCode 中配置机器人。',
        'ink',
      ),
    );
    if (r.phase === 'off') {
      add(
        para(
          '将与「' +
            state.space.title +
            '」共享对话和记忆，私聊提问会使用模型额度。后台操作都要在这台电脑上确认。',
        ),
        actions(btn('允许一次配对', null, () => pair('open'), 'primary')),
      );
    } else {
      add(section(r.title));
      if (r.phase === 'linked') {
        const description =
          '开启后，仅将新私聊请求的待确认提醒、长任务提示和结果文字回传原私聊。可能包含项目内容。每条请求最多跟进两小时，关闭页面所在的 ZCode 窗口或断开连接后停止回传。文件留在电脑上。';
        add(
          para(
            r.channel +
              '已配对。私聊发送“小狐娘 ”加上请求，发送“小狐娘 进度”查看最近三条私聊的结果。执行前仍需在电脑上确认。',
          ),
        );
        const toggle = async () => {
          await act('pairing', {
            mode: 'returns',
            id: r.id,
            space: sid(),
            enabled: !r.returns,
            confirm: true,
          });
          closePanel();
          await refresh();
        };
        if (r.current)
          add(
            row(
              'bell',
              '自动回传结果',
              r.returns ? '已开启 · 点击关闭' : '已关闭 · 点击设置',
              r.returns ? toggle : () => ask('开启私聊回传', description, toggle, '允许回传'),
            ),
            para(description),
          );
        else add(para('切换到关联的对话后可管理结果回传。'));
      } else {
        add(para('在 ' + dateStamp(r.until) + ' 前，用绑定的机器人私聊发送“小狐娘 配对”。'));
        if (r.phase === 'request') {
          add(
            para(
              '收到' +
                r.channel +
                '请求。确认后，这段对话和记忆会用于回答私聊，回复可能包含项目内容。仅在刚刚由你发起时允许。',
              'ink',
            ),
          );
          if (r.current) add(actions(btn('允许此私聊', null, () => pair('grant'), 'primary')));
          else add(para('请先切换到发起配对的对话再确认。'));
        }
      }
      add(actions(btn(r.phase === 'linked' ? '断开私聊' : '取消配对', null, () => pair('close'), 'danger')));
    }
    return title;
  }
  if (
    [
      'project',
      'catalog',
      'lines',
      'line',
      'editLine',
      'briefHistory',
      'briefVersion',
      'models',
      'decisions',
      'handoff',
      'plans',
      'moveDelivery',
    ].includes(name)
  )
    return worklineDialog(ui, p, { add, small, title });
  if (name === 'menu') {
    small('edit', '新对话', showPanel('conversation'));
    add(
      row('computer', s.desktopPet ? '隐藏桌面 PET' : '显示桌面 PET', null, async () => {
        await updateSettings({ desktopPet: !s.desktopPet });
        closePanel();
      }),
      row('chat', s.mini ? '隐藏迷你界面' : '显示迷你界面', null, async () => {
        await updateSettings({ mini: !s.mini });
        closePanel();
        if (!s.mini) toast('切到其他 ZCode 页面时会显示小狐娘。');
      }),
      row('activity', '活动', null, showPanel('activity')),
      row('folder', '我的事项', null, showPanel('lines')),
      row('file', '文件', null, showPanel('files')),
      row('memory', '记忆', null, showPanel('memory')),
      row('settings', '自定义', null, showPanel('settings')),
      row('help', '问题反馈', null, showPanel('feedback')),
      row(s.pause ? 'play' : 'pause', s.pause ? '恢复后台' : '暂停后台', null, async () => {
        await updateSettings({ pause: !s.pause });
        closePanel();
      }),
      rule(),
      section('对话'),
      state.home &&
        sid() !== state.home &&
        row('chat', '回到主对话', null, async () => {
          await act('home');
          closePanel();
          await refresh();
        }),
    );
    const input = field('', '搜索对话和消息', 120);
    input.type = 'search';
    input.style.marginBottom = '6px';
    const matches = element('div');
    function initial() {
      matches.replaceChildren();
      for (const t of state.spaces.slice().reverse()) {
        const current = t.id === sid();
        const change = row('chat', t.title, t.unread ? t.unread + ' 条未读' : null, () => go(t.id));
        if (current) change.classList.add('current');
        matches.append(
          group(
            change,
            current
              ? icon('edit', '重命名', showPanel('conversation', { rename: true, title: '重命名对话' }))
              : null,
          ),
        );
      }
    }
    input.oninput = safely(async () => {
      const query = input.value.trim();
      if (!query) return initial();
      const hits = await act('find', { query });
      if (query !== input.value.trim()) return;
      matches.replaceChildren();
      for (const h of hits)
        matches.append(
          row('chat', h.title, h.preview, async () => {
            ui.seek(h.id, h.n);
            await go(h.id);
          }),
        );
      if (!hits.length) matches.append(para('没有找到匹配的消息。'));
    });
    initial();
    add(input, matches);
  } else if (name === 'conversation') {
    const input = field(a.rename ? state.space.title : '', '输入一个对话名称');
    const save = async () => {
      const title = input.value.trim() || (!a.rename ? '新对话' : '');
      await act(a.rename ? 'rename' : 'create', { title, space: sid() });
      closePanel();
      await refresh();
    };
    input.onkeydown = safely(e => {
      if (!e.isComposing && e.key === 'Enter') return save();
    });
    add(
      para('每段对话都有独立的项目和上下文，个人记忆可跨对话使用。'),
      input,
      actions(btn('取消', null, back, 'flat'), btn(a.rename ? '保存' : '新建', null, save, 'primary')),
    );
  } else if (name === 'add') {
    add(
      row('paper', '添加文件', '图片、PDF、Office、文本或代码，最多 6 份', async () => {
        const space = sid(),
          f = await act('attach', { space });
        if (f && sid() === space) {
          closePanel();
          await refresh();
        }
      }),
      row(
        'folder',
        state.space.root ? '管理项目' : '关联项目',
        state.space.root || '让 ZCode 在项目副本里工作',
        showPanel('project'),
      ),
      row('folder', '我的事项', '设置长期目标、简报和关联项目', showPanel('lines')),
      row('code', 'ZCode 任务', '查看、接手或新建左侧任务', showPanel('sessions')),
      row('file', '选择技能', '输入 @ 或 $技能名 使用', showPanel('skills')),
      row('code', '命令与扩展', '斜杠命令、插件市场和项目 MCP 工具', showPanel('extensions')),
      row('computer', '操作电脑', 'Computer Use · 窗口或整屏，随时改口', () => ui.useSkill('computer-use')),
      row('link', '操作网页', 'Browser Use · 看隔离浏览器的实时画面', () => ui.useSkill('browser-use')),
      row('file', '预览本机网页', '只读 HTML · 离线显示，不运行脚本', async () => {
        const space = sid();
        if ((await act('localWeb', { space })) && sid() === space) {
          closePanel();
          await refresh();
        }
      }),
      row(
        'code',
        '操作动态网页',
        'ZCode 内置浏览器 · 在原生任务中授权',
        showPanel('sessions', { mode: 'browser' }),
      ),
      row('computer', '操作工具', '对话偏好和网页预览尺寸', showPanel('tools')),
      row('pick', '选取单个控件', '手动指定输入框或浏览按钮', showPanel('pick')),
      rule(),
      row('file', '查看交付文件', null, showPanel('files')),
      row('bell', '提醒与跟进', null, showPanel('plans')),
    );
  } else if (name === 'extracted') {
    const f = await act('extractedText', { space: sid(), id: a.id });
    title = f.title;
    add(para('只发送下方提取的文字。原文件保留在本机。'), element('pre', 'readout', f.content));
    if (/\.pdf$/i.test(f.title)) add(para('PDF 只读取文字层，可能含隐藏文字或缺少扫描页。请在发送前核对。'));
    if (/\.xlsx$/i.test(f.title)) add(para('单元格按原始值提取，日期可能显示为数字。公式不会计算。'));
  } else if (name === 'sent') {
    const f = await act('sentFile', { space: sid(), id: a.id });
    title = f.title;
    const pic = element('img', 'photoFull');
    if (f.image) {
      pic.src = f.image;
      pic.alt = f.title;
    }
    add(
      f.image ? pic : element('pre', 'readout', f.content),
      para(
        f.saved
          ? '这份附件已保存在当前对话的本机记录中。'
          : '本机预览仅在本次运行期间保留。可在记忆设置中开启保留后续附件。',
      ),
      actions(
        btn(
          '再次添加到消息',
          'paper',
          async () => {
            await act('reuseFile', { space: sid(), id: a.id });
            closePanel();
            if (!wide.matches) hideRail();
          },
          'primary',
        ),
      ),
    );
    if (f.saved)
      add(
        btn(
          '移除这份附件',
          'remove',
          () =>
            ask(
              '移除本机附件？',
              '将移除这条消息保存的附件，旧备份、已生成的交付和聊天文字会保留。',
              async () => {
                await act('dropAsset', { space: sid(), id: a.id, confirm: true });
                closePanel();
                await refresh();
              },
              '移除',
              true,
            ),
          'danger',
        ),
      );
  } else if (name === 'preview') {
    const f = await act('preview', { id: a.id });
    title = f.title;
    add(para([size(f.size), dateStamp(f.ts), f.applied ? '已写回项目' : ''].filter(Boolean).join(' · ')));
    const options = actions();
    if (f.job)
      options.append(btn('引用这份文件', 'reply', () => ui.quote({ job: f.job, file: f.id }, f.space)));
    if (/\.(txt|md|xlsx|docx)$/i.test(f.title))
      options.append(btn('打开', 'arrow', () => act('openFile', { id: f.id }), 'primary'));
    options.append(
      btn('另存为', 'download', () => act('export', { id: f.id })),
      btn('文件位置', 'folder', () => act('reveal', { id: f.id })),
    );
    add(options);
    if (f.previous !== undefined) add(section('项目里的原文'), element('pre', 'readout', f.previous));
    if (f.content !== undefined)
      add(
        section(f.canApply ? '准备写回的内容' : '预览'),
        f.format === 'sheet' ? previewTable(f.content) : element('pre', 'readout', f.content),
      );
    else add(para('没有内嵌预览，使用关联程序打开文件。'));
    if (f.clipped) add(para('这里只显示前 55,000 字，请打开完整文件核对。', 'alert'));
    if (f.canApply)
      add(
        actions(
          btn(
            '写回项目',
            'check',
            () =>
              ask(
                '写回项目',
                '将这份交付写入原项目的 ' + f.title + '。已有原文件时会先备份，若内容已变更则停止写回。',
                async () => {
                  await act('apply', { id: f.id, confirm: true });
                  closePanel();
                  toast('已写回并回读核对。');
                },
                '确认写回',
              ),
            'primary',
          ),
        ),
      );
  } else if (name === 'recaps') {
    const logs = await act('recaps', { space: sid() });
    title = '整理记录';
    if (!logs.length) add(para('还没有整理记录。'));
    for (const r of logs) {
      add(section([dateStamp(r.ts), r.name].filter(Boolean).join(' · ')));
      for (const item of r.sources) {
        const link = ui.referenceLink({ message: item.message, title: '查看原话' });
        link.addEventListener('click', closePanel, { once: true });
        add(group(para(item.kind + ' · ' + item.quote, 'ink'), link));
      }
    }
  } else if (name === 'memory') {
    small('plus', '添加记忆', showPanel('editMem', { title: '添加记忆' }));
    add(setting(s, updateSettings, 'memory', '使用记忆', '保留偏好和对话摘要', 'memory'));
    if (s.memory) {
      add(
        setting(
          s,
          updateSettings,
          'retainAttachments',
          '在本机保留附件',
          '保存今后发送的图片和文字（含文档提取结果），供追问和备份。关闭后停止自动读取，已存内容仍保留。',
          'paper',
        ),
      );
      add(
        setting(
          s,
          updateSettings,
          'workerHistory',
          '接续后台会话',
          '仅在本机保留，关闭会清除后台会话副本',
          'chat',
        ),
      );
      const { running, last } = state.upkeep;
      const scope = sid();
      const run = async () => {
        await back();
        const data = await act('collectNotes', { space: scope, confirm: true });
        toast(
          '整理了 ' +
            data.groups +
            ' 组记录，新增 ' +
            data.saved +
            ' 条记忆，精简 ' +
            data.tidied +
            ' 份简报。',
        );
        await refresh();
      };
      add(
        setting(s, updateSettings, 'daily', '每日整理', '空闲 30 分钟后整理各对话，使用模型额度', 'time'),
        s.daily && (s.pause || !s.proactive)
          ? para('恢复后台工作并开启主动跟进后，每日整理才会运行。')
          : null,
        last
          ? para(
              dateStamp(last.ts) +
                ' · ' +
                (last.error ||
                  '整理 ' +
                    last.groups +
                    ' 组，精简 ' +
                    last.tidied +
                    ' 份简报' +
                    (last.refused ? '，' + last.refused + ' 份保留原文' : '')),
            )
          : null,
        actions(
          btn('整理记录', null, showPanel('recaps')),
          running
            ? btn('停止整理', null, () => act('cancelNotes'), 'danger')
            : btn('现在整理', null, () =>
                ask(
                  '整理当前对话？',
                  '使用模型从新增聊天和交付里摘录决定、约定和待定问题，精简超长事项简报并保留原版。会使用模型额度。',
                  run,
                  '开始整理',
                ),
              ),
        ),
      );
    }
    for (const personal of [true, false]) {
      const rows = state.memories.filter(m => !m.space === personal);
      add(section(personal ? '个人记忆' : '这段对话'));
      if (!rows.length) add(para('还没有保存记忆。'));
      for (const m of rows) {
        const r = element(
          'div',
          'row',
          element(
            'div',
            'main',
            span(m.fact, 'plainText'),
            element(
              'small',
              '',
              [
                dateStamp(m.ts),
                { correction: '纠正', constraint: '约束', open_question: '待决定', context_gap: '已定事项' }[
                  m.kind
                ] || (m.origin ? '来自对话' : '手动保存'),
                m.expires ? '到期 ' + dateStamp(m.expires) : '',
                state.lines.find(x => x.id === m.line)?.name,
              ]
                .filter(Boolean)
                .join(' · '),
            ),
          ),
          icon('edit', '编辑记忆', showPanel('editMem', { memory: m, title: '编辑记忆' })),
          icon('remove', '忘记', () =>
            ask(
              '忘记这条记忆',
              '聊天记录仍留在本机。相关旧对话和摘要会退出后续模型上下文。',
              async () => {
                await act('forget', { id: m.id });
                await refresh();
                return back();
              },
              '忘记',
              true,
            ),
          ),
        );
        add(r);
      }
    }
    if (state.space.summary) add(section('较早对话的摘要'), para(state.space.summary, 'ink'));
    add(
      rule(),
      row('rotate', '从这里重新开始', '保留历史和已保存的记忆', () =>
        ask(
          '从这里重新开始',
          '本段历史仍可查看。小狐娘将不再参考之前的聊天，已保存的记忆继续生效。',
          async () => {
            await act('reset', { space: sid() });
            ui.seek(sid());
            closePanel();
            await refresh();
          },
          '重新开始',
        ),
      ),
    );
  } else if (name === 'editMem') {
    const input = field(a.memory?.fact, '想让小狐娘记住什么？', 280, 'textarea');
    const personal = element('input');
    personal.type = 'checkbox';
    add(input);
    if (!a.memory) add(element('label', 'row', personal, '所有对话都可使用'));
    else add(para('修改后会开始新的上下文，原聊天记录保留在本机。'));
    add(
      actions(
        btn('取消', null, back, 'flat'),
        btn(
          '保存',
          null,
          async () => {
            if (a.memory) await act('editMemory', { id: a.memory.id, fact: input.value });
            else await act('memorize', { space: sid(), fact: input.value, personal: personal.checked });
            await refresh();
            return back();
          },
          'primary',
        ),
      ),
    );
  } else if (name === 'quiet') {
    const make = value => {
      const n = element('input');
      n.type = 'time';
      n.value = value;
      return n;
    };
    const start = make(s.quietStart || '22:00'),
      end = make(s.quietEnd || '08:00');
    const save = async (quietStart, quietEnd) => {
      await updateSettings({ quietStart, quietEnd });
      return back();
    };
    add(
      para('这段时间不发桌面通知。对话中的结果和提醒会正常送达。'),
      element('div', 'time', start, span('至'), end),
      actions(
        btn('关闭免打扰', null, () => save('', '')),
        btn('保存', null, () => save(start.value, end.value), 'primary'),
      ),
    );
  } else if (name === 'preferences') {
    const input = field(s.instructions, '你想让我怎样与你合作？', 1400, 'textarea');
    input.rows = 6;
    add(
      input,
      para('偏好会用于所有对话和交付。请勿填写密码、密钥或验证码。'),
      actions(
        btn('取消', null, back, 'flat'),
        btn(
          '保存',
          null,
          async () => {
            await updateSettings({ instructions: input.value.trim() });
            return back();
          },
          'primary',
        ),
      ),
    );
  } else if (name === 'ask') {
    const doIt = btn(
      a.yes,
      null,
      async () => {
        doIt.disabled = true;
        try {
          await a.action();
        } finally {
          doIt.disabled = false;
        }
      },
      a.danger ? 'danger' : 'primary',
    );
    add(para(a.text, 'ink'), actions(btn('取消', null, back, 'flat'), doIt));
  } else if (name === 'pick') {
    const hint = para(
      '点击开始后，5 秒内把鼠标移到目标按钮或输入框上。只会读取这个控件的名称与类型，还要你确认才会操作。',
      'ink',
    );
    hint.id = 'pickHint';
    const choose = btn(
      '开始选取',
      'pick',
      async () => {
        const id = ++ui.pickCount;
        choose.disabled = true;
        hint.textContent = '正在准备本机控件…';
        try {
          const r = await act('pick');
          if (id === ui.pickCount && ui.panel === p && r) {
            ui.pick = r;
            await renderPanel(p);
          }
        } finally {
          choose.disabled = false;
          if (!ui.pick && id === ui.pickCount) hint.textContent = '可以重新选取目标控件。';
        }
      },
      'primary',
    );
    if (!ui.pick)
      add(
        hint,
        para('需要 Windows UI Automation 和 .NET Framework 3.5 或 4.x。密码框和部分自绘控件不可操作。'),
        actions(choose),
      );
    else {
      const selected = ui.pick,
        fill = selected.kind === 'fill';
      const input = field('', '填写到选中的输入框', 2000, 'textarea');
      const confirm = btn(
        fill ? '确认填写' : '确认点击',
        'check',
        async () => {
          confirm.disabled = true;
          try {
            await act('perform', { id: selected.id, body: fill ? input.value : '', confirm: true });
            closePanel();
          } catch (e) {
            ui.pick = null;
            await renderPanel(p);
            throw e;
          }
        },
        'primary',
      );
      add(
        para(selected.app + ' · ' + selected.title),
        para(selected.name, 'ink'),
        fill ? input : null,
        selected.replacing ? para('将替换此输入框的当前内容。', 'alert') : null,
        para('仅执行一次，两分钟后选取失效。'),
        actions(btn('取消', null, closePanel, 'flat'), confirm),
      );
    }
  }

  return title;
}
