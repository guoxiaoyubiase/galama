// Read-only, in-memory OOXML reader for Windows 7 (.NET Framework 3.5+).
// No Office installation, shell automation, formula evaluation or external parts.
namespace Galama
{
    using System;
    using System.Collections.Generic;
    using System.Globalization;
    using System.IO;
    using System.IO.Packaging;
    using System.Text;
    using System.Xml;

    internal sealed class OfficeText
    {
        private const string Rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
        private const string NS = "http://schemas.openxmlformats.org/";
        private readonly XmlNamespaceManager ns = new XmlNamespaceManager(new NameTable());
        private readonly StringBuilder text = new StringBuilder();
        private readonly Package package;
        private int remaining = 8 * 1024 * 1024;

        private OfficeText(Package input)
        {
            package = input;
            ns.AddNamespace("w", NS + "wordprocessingml/2006/main");
            ns.AddNamespace("s", NS + "spreadsheetml/2006/main");
            ns.AddNamespace("p", NS + "presentationml/2006/main");
            ns.AddNamespace("a", NS + "drawingml/2006/main");
        }

        private static MemoryStream CopyLimited(Stream source, int limit)
        {
            MemoryStream result = new MemoryStream();
            byte[] buffer = new byte[8192];
            int count;
            while ((count = source.Read(buffer, 0, buffer.Length)) != 0)
            {
                if ((limit -= count) < 0) throw new InvalidDataException();
                result.Write(buffer, 0, count);
            }
            result.Position = 0;
            return result;
        }

        private void Append(string value)
        {
            if (value.Length > 42000 - text.Length) throw new InvalidDataException();
            text.Append(value);
        }

        private XmlDocument Xml(PackagePart part)
        {
            XmlReaderSettings settings = new XmlReaderSettings();
            settings.XmlResolver = null;
            // The 3.5 runtime predates DtdProcessing.
#pragma warning disable 618
            settings.ProhibitDtd = true;
#pragma warning restore 618
            settings.IgnoreComments = true;
            settings.IgnoreProcessingInstructions = true;
            using (Stream stream = part.GetStream(FileMode.Open, FileAccess.Read))
            using (MemoryStream xml = CopyLimited(stream, Math.Min(remaining, 2097152)))
            {
                remaining -= (int)xml.Length;
                XmlDocument doc = new XmlDocument();
                doc.PreserveWhitespace = true;
                doc.XmlResolver = null;
                // Bound traversal cost and depth even on small, dense inputs.
                using (XmlReader check = XmlReader.Create(xml, settings))
                {
                    int count = 0;
                    while (check.Read())
                        if (check.Depth > 64 || ++count > 120000) throw new InvalidDataException();
                }
                xml.Position = 0;
                using (XmlReader reader = XmlReader.Create(xml, settings)) doc.Load(reader);
                return doc;
            }
        }

        private PackagePart Linked(PackagePart owner, XmlElement node, string kind, string prefix)
        {
            PackageRelationship rel = owner.GetRelationship(node.GetAttribute("id", Rel));
            if (rel.TargetMode != TargetMode.Internal || rel.RelationshipType != Rel + "/" + kind)
                throw new InvalidDataException();
            Uri uri = PackUriHelper.ResolvePartUri(owner.Uri, rel.TargetUri);
            if (!uri.OriginalString.StartsWith(prefix, StringComparison.Ordinal) ||
                !uri.OriginalString.EndsWith(".xml", StringComparison.Ordinal))
                throw new InvalidDataException();
            return package.GetPart(uri);
        }

        private void Word(PackagePart main)
        {
            XmlDocument doc = Xml(main);
            foreach (XmlElement p in doc.SelectNodes("/w:document/w:body//w:p[not(ancestor::w:del or ancestor::w:moveFrom or ancestor::w:txbxContent)]", ns))
            {
                foreach (XmlElement node in p.SelectNodes(".//w:r[not(w:rPr/w:vanish or w:rPr/w:webHidden or ancestor::w:del or ancestor::w:moveFrom or ancestor::w:txbxContent)]/*", ns))
                {
                    if (node.NamespaceURI != ns.LookupNamespace("w")) continue;
                    if (node.LocalName == "t") Append(node.InnerText);
                    if (node.LocalName == "tab") Append("\t");
                    if (node.LocalName == "br" || node.LocalName == "cr") Append("\n");
                }
                Append("\n");
            }
        }

        private void Slides(PackagePart main)
        {
            int n = 0;
            foreach (XmlElement item in Xml(main).SelectNodes("/p:presentation/p:sldIdLst/p:sldId", ns))
            {
                if (++n > 150) throw new InvalidDataException();
                XmlDocument slide = Xml(Linked(main, item, "slide", "/ppt/slides/"));
                if (Hidden(slide.DocumentElement, "show", false)) continue;
                int before = text.Length;
                foreach (XmlElement p in slide.SelectNodes("/p:sld/p:cSld/p:spTree//a:p[not(ancestor::p:sp/p:nvSpPr/p:cNvPr[@hidden='1' or @hidden='true'])]", ns))
                {
                    foreach (XmlElement run in p.SelectNodes("a:r/a:t | a:br", ns))
                        Append(run.LocalName == "br" ? "\n" : run.InnerText);
                    Append("\n");
                }
                if (text.Length > before && text.ToString(before, text.Length - before).Trim().Length > 0)
                    text.Insert(before, "幻灯片 " + n + "\n");
            }
        }

        private static bool Hidden(XmlElement el, string key, bool value)
        {
            string attr = el.GetAttribute(key);
            return attr != "" && XmlConvert.ToBoolean(attr) == value;
        }

        private string RichText(XmlNode node)
        {
            if (node == null) return "";
            StringBuilder result = new StringBuilder();
            foreach (XmlElement piece in node.SelectNodes("s:t | s:r/s:t", ns))
                result.Append(piece.InnerText);
            return result.ToString();
        }

        private static int Number(string raw)
        {
            return Int32.Parse(raw, NumberStyles.None, CultureInfo.InvariantCulture);
        }

        private string Cell(XmlElement cell, List<string> strings)
        {
            // Formula caches may be stale. Never pass them as real values.
            if (cell.SelectSingleNode("s:f", ns) != null) return "[公式未读取]";
            XmlNode v = cell.SelectSingleNode("s:v", ns);
            string raw = v == null ? "" : v.InnerText;
            switch (cell.GetAttribute("t"))
            {
                case "inlineStr": return RichText(cell.SelectSingleNode("s:is", ns));
                case "s": return strings[Number(raw)];
                case "b": return XmlConvert.ToBoolean(raw) ? "TRUE" : "FALSE";
                case "e": return "[错误值]";
                case "": case "n": case "str": case "d": return raw;
                default: throw new InvalidDataException();
            }
        }

        private static int Column(string cell, int fallback)
        {
            if (cell == "") return fallback;
            int i = 0, column = 0;
            while (i < cell.Length && cell[i] >= 'A' && cell[i] <= 'Z')
            {
                column = column * 26 + (cell[i++] - 'A' + 1);
                if (column > 16384) throw new InvalidDataException();
            }
            if (column < fallback || Number(cell.Substring(i)) < 1) throw new InvalidDataException();
            return column;
        }

        private void Workbook(PackagePart main)
        {
            List<string> strings = new List<string>();
            Uri uri = new Uri("/xl/sharedStrings.xml", UriKind.Relative);
            if (package.PartExists(uri))
                foreach (XmlNode item in Xml(package.GetPart(uri)).SelectNodes("/s:sst/s:si", ns))
                    strings.Add(RichText(item));
            int n = 0;
            foreach (XmlElement item in Xml(main).SelectNodes("/s:workbook/s:sheets/s:sheet", ns))
            {
                string state = item.GetAttribute("state");
                if (state != "" && state != "visible") continue;
                if (++n > 40) throw new InvalidDataException();
                XmlDocument doc = Xml(Linked(main, item, "worksheet", "/xl/worksheets/"));
                bool[] hidden = new bool[16385];
                foreach (XmlElement col in doc.SelectNodes("/s:worksheet/s:cols/s:col", ns))
                    if (Hidden(col, "hidden", true))
                    {
                        int min = Number(col.GetAttribute("min")), max = Number(col.GetAttribute("max"));
                        if (min < 1 || max < min || max > 16384) throw new InvalidDataException();
                        for (int i = min; i <= max; i++) hidden[i] = true;
                    }
                bool first = true;
                int index = 0;
                foreach (XmlElement row in doc.SelectNodes("/s:worksheet/s:sheetData/s:row", ns))
                {
                    index = row.HasAttribute("r") ? Number(row.GetAttribute("r")) : index + 1;
                    if (Hidden(row, "hidden", true)) continue;
                    int next = 1, written = 0;
                    foreach (XmlElement cell in row.SelectNodes("s:c", ns))
                    {
                        int column = Column(cell.GetAttribute("r"), next);
                        next = column + 1;
                        if (hidden[column]) continue;
                        string value = Cell(cell, strings).Replace('\r', ' ').Replace('\n', ' ').Replace('\t', ' ');
                        if (String.IsNullOrEmpty(value)) continue;
                        if (first) { Append("工作表「" + item.GetAttribute("name") + "」\n"); first = false; }
                        if (written == 0) Append("第" + index + "行");
                        Append(new string('\t', column - written));
                        Append(value);
                        written = column;
                    }
                    if (written != 0) Append("\n");
                }
            }
        }

        public static int Read(string kind)
        {
            string path;
            switch (kind)
            {
                case "docx": path = "/word/document.xml"; break;
                case "xlsx": path = "/xl/workbook.xml"; break;
                case "pptx": path = "/ppt/presentation.xml"; break;
                default: return 2;
            }
            using (MemoryStream input = CopyLimited(Console.OpenStandardInput(), 5242880))
            using (Package pkg = Package.Open(input, FileMode.Open, FileAccess.Read))
            {
                int count = 0;
                foreach (PackagePart part in pkg.GetParts())
                {
                    if (++count > 512 || part.ContentType.IndexOf("macroEnabled", StringComparison.OrdinalIgnoreCase) >= 0 ||
                        part.ContentType.IndexOf("vba", StringComparison.OrdinalIgnoreCase) >= 0 ||
                        part.Uri.OriginalString.EndsWith("vbaProject.bin", StringComparison.OrdinalIgnoreCase))
                        return 2;
                }
                OfficeText office = new OfficeText(pkg);
                PackagePart main = pkg.GetPart(new Uri(path, UriKind.Relative));
                if (kind == "docx") office.Word(main);
                else if (kind == "xlsx") office.Workbook(main);
                else office.Slides(main);
                string output = office.text.ToString().Trim();
                if (output.Length < 1 || output.Length > 42000) return 2;
                byte[] bytes = Encoding.UTF8.GetBytes(output);
                if (bytes.Length > 98304) return 2;
                Console.OpenStandardOutput().Write(bytes, 0, bytes.Length);
                return 0;
            }
        }
    }
}
