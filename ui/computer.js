  const instruction = $('instruction');
  const names = {
    workflow: '自动规划 · 最多 4 步',
    note: '文本笔记', word: 'Word 文档', sheet: 'Excel 表格', web: '打开网页',
    search: '浏览器搜索', fill: '填写文本框', click: '点击按钮',
  };
  const localAction = (action, extra = {}, after) =>
    change(action, { topic, version: data.computer.version, ...extra }, after);
  function previewCommand(request, after) {
    return localAction('preview', { goal: request }, after);
  }

  function sample(request) {
    if (instruction.value && instruction.value !== request) {
      return confirm('替换输入内容', '将把下方示例放入输入框，原文字会被替换。\n\n' + request, '使用示例',
        () => { modal.close(); setInstruction(request); });
    }
    setInstruction(request);
  }
  function setInstruction(request) {
    instruction.value = request;
    instruction.focus();
    instruction.setSelectionRange(request.length, request.length);
  }
  function clearDesk() {
    return localAction('clearComputer');
  }
  function sendCommand() {
    const value = instruction.value.trim();
    if (!value) { instruction.focus(); return; }
    if (/^(?:取消|暂停|停止)$/.test(value)) return clearDesk();
    return previewCommand(instruction.value);
  }
  instruction.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing && !changing && data && !modal.open) {
      e.preventDefault();
      Promise.resolve(sendCommand()).catch(showError);
    }
  });

  function modelDialog() {
    const current = instruction.value;
    const kind = select(['workflow', 'word', 'sheet', 'note'].map(id => [id, names[id]]),
      /https:|随后|然后|再写|再做|并且/i.test(current) ? 'workflow' : /表格|excel|清单表/i.test(current) ?
        'sheet' : /笔记|记事本|便签/.test(current) ? 'note' : /word|文档|发布说明/i.test(current) ? 'word' : 'workflow', '操作类型');
    const request = field(current, 4000, 6, '把这些材料整理成一份简短的周报，分进展、风险和下一步。');
    const model = data.settings.model;
    const labelText = data.models.find(m => m.id === model)?.label || model || '跟随 ZCode';
    showDialog('模型规划', [
      label('操作类型', kind, '可起草笔记、文档、表格，或打开你给出的 HTTPS 链接。每步都需要确认。'), label('给模型的要求与材料', request),
      div('note', '将以上内容发送到新的 ZCode 会话，使用「' + labelText +
        '」，会消耗模型额度。请勿填写密码或密钥。控件选择和原窗口内容不会随要求发送。'),
    ], [cancel(), btn('生成预览', () => localAction('writeDocument', { kind: kind.value, goal: request.value, model },
      () => { instruction.value = request.value; }), 'solid', 'send')]);
    request.focus();
  }
  function pickDialog() {
    showDialog('选取一个控件', [
      el('p', 'small', '先把目标窗口放到旁边。点击下方按钮，倒计时开始后把鼠标停在要操作的控件上，不用点击。'),
      div('note', '5 秒后读取鼠标下的一个控件。请选有名称的 Windows 文本框，或「预览」「下一页」等浏览按钮。浏览器页面、密码框和发送按钮不支持。'),
      div('note', '仅在本机核对窗口名、控件名称和原值。选取有效期 2 分钟。不会上传桌面或自动点击。'),
    ], [cancel(), btn('开始选取', () => localAction('pick'), 'solid', 'pointer')]);
  }

  function diagnosticDialog() {
    const start = btn('开始自检', () => {
      start.disabled = true;
      start.textContent = '正在检查…';
      return change('diagnose', {}, r => {
        showDialog('控件自检通过', [
          div('row positive', icon('check'), title('.NET Framework ' + r.framework + ' · UI Automation 可用')),
          el('p', 'small', '示例窗口已完成中文填写、回读和一次预览点击。原文或窗口改变时未执行旧操作。'),
          div('note', '已验证本机助手。其他程序是否支持，取决于它们提供的控件类型和权限。'),
        ], [btn('完成', () => modal.close(), 'solid')]);
      }).finally(() => { start.disabled = false; start.textContent = '开始自检'; });
    }, 'solid', 'check');
    showDialog('本机控件自检', [
      el('p', 'small', '将用本机 .NET Framework 编译随附助手，在专用临时窗口里测试填写、点击、回读和过期保护。'),
      div('note', '无需模型或网络。不读取其他窗口、剪贴板和鼠标位置，不会打开浏览器或 Office。'),
    ], [cancel(), start]);
  }

  function fileCard(file) {
    const text = div('column grow brief', title(names[file.kind]), sub(date(file.at) + ' · ' + file.size.toLocaleString('zh-CN') + ' 字节'));
    const open = btn('打开', () => confirm('打开本机文件', '将用系统关联应用打开已回读核对的文件。\n\n' +
      file.path, '打开文件', () => change('openDocument', { name: file.name }, () => toast('已交给默认应用'))),
    'line compact', 'open');
    open.disabled = !data.computer.available;
    return div('card local-file', div('row', icon(file.kind === 'sheet' ? 'table' : 'note'), text, open),
      el('details', '', el('summary', '', file.name), label('完整路径', copyPath(file.path))));
  }

  function targetRow(t) {
    return div('target column', div('row', icon('pointer'), title(t.name), gap(), sub(t.app)),
      div('small muted', t.title), t.replacing && div('small caution', '将替换原有文字，请先核对原窗口。'));
  }
  function editPreview(p) {
    const value = field(p.body, p.kind === 'fill' ? 2000 : 12000, 8);
    const version = data.computer.version;
    showDialog('修改预览', [label(p.kind === 'web' ? '网址' : '内容', value,
      p.rows && '每行一条，用制表符、竖线或逗号分列。')],
    [cancel(), btn('更新预览', () => localAction('preview', { version, edit: true, body: value.value }), 'solid')]);
    value.focus();
  }

  function previewCard(p) {
    const { sequence, position, hold } = data.computer;
    const version = data.computer.version;
    const panel = div('card proposal column');
    if (sequence.length > 1) {
      panel.append(div('row', title('第 ' + (position + 1) + ' 步，共 ' + sequence.length + ' 步'), gap(),
        sub('逐步确认')),
      div('row wrap steps', ...sequence.map((kind, index) => el('span',
        index === position ? 'step current' : 'step', (index < position ? '✓ ' : (index + 1) + ' ') + names[kind]))));
    }
    if (hold) {
      panel.append(sub('后续步骤尚未执行，可以继续核对或在这里结束。'),
        div('row wrap', btn('取消后续', clearDesk, 'line compact'), gap(),
          btn('下一步预览', () => localAction('nextStep', { version }), 'solid compact', 'arrow')));
      return panel;
    }
    panel.append(div('row', el('span', 'tag review', '待确认'), title(names[p.kind]), gap(), sub(p.origin)));
    if (p.target) panel.append(targetRow(p.target));
    if (p.url) {
      panel.append(div('target column', title(new URL(p.url).hostname),
        p.kind === 'search' && div('small pre', p.body), div('sub pre', p.url)));
      panel.append(sub('确认后将用默认浏览器访问该地址。请核对域名和可能发出的信息。'));
    } else if (p.rows) {
      const grid = el('table');
      p.rows.forEach((row, i) => grid.append(el('tr', '', row.map(cell => el(i ? 'td' : 'th', '', cell)))));
      panel.append(div('sheet', grid), sub(p.rows.length + ' 行 × ' + p.rows[0].length + ' 列 · 全部按文字保存'));
    } else if (p.kind !== 'click') {
      panel.append(div('doc-body pre', p.body));
    }
    if (p.file) panel.append(el('details', 'destination', el('summary', '', '新建至本机 · ' + p.file.name),
      label('文件完整路径', copyPath(p.file.path))));
    const approve = p.file ? '确认新建' : p.url ? '确认访问' : p.kind === 'fill' ? '确认填写' : '确认点击';
    const execute = () => localAction('approveComputer', { version, confirm: true }, () => { instruction.value = ''; });
    const finalReview = () => {
      if (p.file) return execute();
      showDialog('仅执行这一次', [
        p.target && targetRow(p.target),
        el('p', 'pre small', p.url || (p.kind === 'fill' ? p.body : '点击「' + p.body + '」')),
        div('note', '确认后立即执行一次，请核对目标和内容。'),
      ], [cancel(), btn(approve, execute, 'solid', 'check')]);
    };
    panel.append(div('row wrap tight', btn(sequence.length > 1 ? '取消剩余' : '放弃', clearDesk, 'compact'), gap(),
      p.kind !== 'click' && btn('修改', () => editPreview(p), 'line compact', 'edit'),
      btn(approve, finalReview, 'solid compact', 'check')),
    sub('预览有效至 ' + date(p.until) + '，过期后需要重新确认。'));
    return panel;
  }
  const examples = [
    ['note', '记一条笔记', '记事本写下：周五核对安装包签名\n保存验收记录'],
    ['table', '制作表格', 'Excel：任务|负责人|状态\n安装测试|小林|进行中\n文档复核|小乔|待验收'],
    ['note', '新建文档', 'Word：项目进展\n本周已完成安装测试。\n下一步核对交付清单。'],
    ['globe', '网页搜索', '搜索：Windows 7 SP1 使用手册'],
  ];
  let countdown;
  function drawComputer() {
    clearInterval(countdown);
    main.replaceChildren();
    const { pick, proposal, message, files, available } = data.computer;
    const writer = data.writer;
    const busy = active(writer);
    const editing = !busy && !proposal && (!pick || pick.status === 'ready');
    $('desktop-input').hidden = !editing;
    if (message) main.append(div('desk-message small', message));
    if (busy || writer.note || writer.status === 'failed') {
      main.append(div('card column', div('row', title('模型规划'), gap(), tag(writer)),
        div('pre small', writer.note || '正在整理操作步骤，完成后将在这里等你核对。'),
        div('row wrap', ...jobActions(writer), !busy && btn('收起', () => change('clearWriter', ref(writer)), 'compact'))));
    }
    if (proposal) main.append(previewCard(proposal));
    else if (pick) {
      const content = div('card column', div('row', title(pick.target ? '已选取控件' : '选取中'), gap(),
        btn('取消选取', clearDesk, 'line compact')));
      if (pick.target) {
        const example = pick.target.kind === 'click' ? '点击「' + pick.target.name + '」' : '填写：发布清单';
        content.append(targetRow(pick.target), sub('有效至 ' + date(pick.until)), btn(example, () => sample(example), 'soft'));
      } else {
        const status = div('note');
        const updateCountdown = () => {
          const remaining = Math.max(0, Math.ceil((pick.at - Date.now()) / 1000));
          status.textContent = !pick.at ? '正在准备本机控件助手…' : remaining ?
            '把鼠标停在目标控件上，' + remaining + ' 秒后选取。' : '正在核对控件…';
        };
        updateCountdown();
        countdown = setInterval(updateCountdown, 250);
        content.append(status);
      }
      main.append(content);
    } else if (!busy) {
      const pickButton = btn('选取控件', pickDialog, 'soft compact', 'pointer');
      pickButton.disabled = !available;
      main.append(div('desk-intro column',
        div('row', div('column grow brief', el('h2', '', '用文字操作电脑'), sub('先预览，确认后只执行一次。')), pickButton),
        div('examples', ...examples.map(([sym, name, example]) =>
          btn(name, () => sample(example), 'line', sym))),
        div('row wrap tight', btn('试试连续操作', () => sample('分步：\n记事本：周五检查安装包\n---\nExcel：项目|状态\n安装|待确认\n签名|待核对'), 'compact soft', 'list'),
          gap(), available && btn('控件自检', diagnosticDialog, 'compact', 'check')),
        sub(available ? '打开网页请写明完整 HTTPS 网址。填写或点击前请先选取控件。' :
          '当前仅支持新建本地文档。Windows 控件和浏览器需在本机 Windows 上使用。')));
    }
    if (editing) {
      const model = btn('模型规划', modelDialog, 'compact', 'edit');
      model.disabled = data.access !== 'ready' || !!pick;
      $('desk-actions').replaceChildren(pick ? sub('仅操作已选控件') : model, gap(),
        btn('本机预览', sendCommand, 'solid compact', 'arrow'));
      if (data.access !== 'ready' && !pick) main.append(div('row wrap',
        sub('本机预览无需模型。拟稿需要会话权限。'),
        btn(data.access === 'denied' ? '授权' : '刷新', () => change(data.access === 'denied' ? 'grant' : 'refresh'), 'line compact')));
    }
    if (files.length) {
      main.append(div('row recent', title('最近新建的文件'), gap(), sub('本机 · ' + files.length + ' 份')));
      main.append(...files.map(fileCard));
    }
  }
