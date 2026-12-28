import { element } from './dom.js';
function messageText(text, plain) {
  const node = element('div', 'bubble');
  if (plain) {
    node.append(text);
    return node;
  }
  const pieces = text.split(
    /(\x60\x60\x60[\s\S]+?\x60\x60\x60|\*\*[^*\n]{1,400}\*\*|\x60[^\x60\n]{1,400}\x60)/g,
  );
  pieces.forEach((v, i) => {
    if (i % 2 === 0) node.append(v);
    else if (v.startsWith('***')) node.append(v);
    else if (v.startsWith('**')) node.append(element('strong', '', v.slice(2, -2)));
    else if (v.length > 5 && v.startsWith('\x60\x60\x60'))
      node.append(element('pre', '', v.slice(3, -3).replace(/^[\w#+.-]*\r?\n/, '')));
    else node.append(element('code', '', v.slice(1, -1)));
  });
  return node;
}
function previewTable(value, small = false) {
  const lines = value.trim().split(/\r?\n/),
    table = element('table');
  for (const [i, line] of lines.slice(0, small ? 4 : 101).entries()) {
    const tr = element('tr');
    for (const cell of line.split('\t').slice(0, small ? 4 : 16)) tr.append(element(i ? 'td' : 'th', '', cell));
    table.append(tr);
  }
  return element('div', small ? 'sheetPreview' : 'tableWrap', table);
}

export { messageText, previewTable };
