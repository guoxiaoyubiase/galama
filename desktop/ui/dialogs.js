import { previewTable } from './format.js';
import { act } from './bridge.js';
import {
  setting,
  $,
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
  const { state, sid, showPanel, closePanel, updateSettings, ask, refresh, back, renderPanel, hideRail, wide } =
    ui;
  const { name, args: a } = p,
    s = state.settings;
  if (name === 'menu') {
    small('edit', '新对话', showPanel('conversation'));
    add(
      row('chat', s.mini ? '隐藏迷你界面' : '显示迷你界面', null, async () => {
        await updateSettings({ mini: !s.mini });
        closePanel();
        if (!s.mini) toast('切到其他 ZCode 页面时会显示小狐娘。');
      }),
      row('activity', '活动', null, showPanel('activity')),
      row('file', '文件', null, showPanel('files')),
      row('memory', '记忆', null, showPanel('memory')),
      row('settings', '自定义', null, showPanel('settings')),
      row(s.pause ? 'play' : 'pause', s.pause ? '恢复后台' : '暂停后台', null, async () => {
        await updateSettings({ pause: !s.pause });
        closePanel();
      }),
      rule(),
      section('对话'),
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
            ui.page = Math.max(90, Math.min(400, h.depth || 90));
            await go(h.id);
            const n = $('thread').querySelector('[data-n="' + h.n + '"]');
            if (n) {
              n.scrollIntoView({ block: 'center' });
              n.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 600 });
            } else if (h.n) toast('已切换对话。这条记录在较早的历史里。');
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
      row('paper', '添加文件', '图片、文本、代码、CSV 或 TSV', async () => {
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
      row('pick', '操作电脑', '选取窗口中的按钮或输入框', showPanel('pick')),
      rule(),
      row('file', '查看交付文件', null, showPanel('files')),
      row('bell', '提醒与跟进', null, showPanel('activity')),
    );
  } else if (name === 'project') {
    if (state.space.root) {
      title = state.space.root;
      add(
        para('已关联这个项目。原文件会留在原处，改动需要你预览并确认写回。', 'ink'),
        btn(
          '断开项目',
          'x',
          () =>
            ask(
              '断开项目',
              '将停止这个项目的执行和文件跟进，已交付的文件仍会保留。',
              async () => {
                await act('disconnect', { space: sid() });
                closePanel();
              },
              '断开',
              true,
            ),
          'danger',
        ),
      );
    } else {
      add(
        para(
          '选择一个本地文件夹。派发项目任务时，ZCode 会读取经过筛选的文本副本，所需内容可能发送给 OpenAI。请只选择适合分享的项目。',
          'ink',
        ),
        para('改动先在副本中交付。只有你确认后，才会逐个写回原项目。'),
        actions(
          btn(
            '选择文件夹',
            'folder',
            async () => {
              await act('connect', { space: sid() });
              closePanel();
            },
            'primary',
          ),
        ),
      );
    }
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
      para('这是你发送的附件。本机预览仅在本次运行期间保留，较早的附件会从内存释放。'),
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
  } else if (name === 'memory') {
    small('plus', '添加记忆', showPanel('editMem', { title: '添加记忆' }));
    add(setting(s, updateSettings, 'memory', '使用记忆', '保留偏好和对话摘要', 'memory'));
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
            element('small', '', dateStamp(m.ts) + ' · ' + (m.origin ? '来自对话' : '手动保存')),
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
            closePanel();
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
