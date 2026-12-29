// Generate a small PDF with real page, font, stream and xref objects. Test
// inputs are ASCII, without any data from local documents or browser profiles.
export function pdf(...pages) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [' +
      pages.map((_, i) => 4 + 2 * i + ' 0 R').join(' ') +
      '] /Count ' +
      pages.length +
      ' >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  for (const text of pages) {
    const stream = 'BT /F1 12 Tf 10 140 Td (' + text + ') Tj ET\n';
    objects.push(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Resources << /Font << /F1 3 0 R >> >> /Contents ' +
        (objects.length + 2) +
        ' 0 R >>',
      '<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream',
    );
  }
  let file = '%PDF-1.4\n';
  const count = objects.length + 1;
  let table = 'xref\n0 ' + count + '\n0000000000 65535 f\r\n';
  objects.forEach((obj, i) => {
    table += String(file.length).padStart(10, '0') + ' 00000 n\r\n';
    file += i + 1 + ' 0 obj\n' + obj + '\nendobj\n';
  });
  return Buffer.from(
    file + table + 'trailer\n<< /Root 1 0 R /Size ' + count + ' >>\nstartxref\n' + file.length + '\n%%EOF\n',
  );
}
