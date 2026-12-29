"""Generate disposable in-memory Office packages. No user paths or Office installation."""
import base64
import io
import json
import zipfile

NS = "http://schemas.openxmlformats.org/"
REL = NS + "officeDocument/2006/relationships"
XML = NS + "package/2006/"


def links(kind, targets):
    return (
        f'<Relationships xmlns="{XML}relationships">'
        + "".join(
            f'<Relationship Id="rId{i}" Type="{REL}/{kind}" Target="{item}"{mode}/>'
            for i, (item, mode) in enumerate(targets, 1)
        )
        + "</Relationships>"
    )


def archive(parts):
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w", compression=zipfile.ZIP_DEFLATED) as out:
        out.writestr(
            "[Content_Types].xml",
            f'<Types xmlns="{XML}content-types"><Default Extension="xml" ContentType="application/xml"/>'
            '<Default Extension="bin" ContentType="application/octet-stream"/>'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            "</Types>",
        )
        for path, value in parts.items():
            out.writestr(path, value)
    return base64.b64encode(data.getvalue()).decode("ascii")


def word(content, header="", **extra):
    return archive(
        {
            "word/document.xml": header
            + f'<w:document xmlns:w="{NS}wordprocessingml/2006/main"><w:body><w:p>'
            + content
            + "</w:p></w:body></w:document>",
            "word/comments.xml": "<comment>not in body</comment>",
            **extra,
        }
    )


def slides(external=False):
    text = f'<p:sld xmlns:p="{NS}presentationml/2006/main" xmlns:a="{NS}drawingml/2006/main"'
    parts = {
        "ppt/presentation.xml": (
            f'<p:presentation xmlns:p="{NS}presentationml/2006/main" xmlns:r="{REL}"><p:sldIdLst>'
            '<p:sldId r:id="rId3"/><p:sldId r:id="rId1"/><p:sldId r:id="rId2"/>'
            "</p:sldIdLst></p:presentation>"
        ),
        "ppt/_rels/presentation.xml.rels": links(
            "slide",
            [
                ("slides/slide1.xml", ""),
                ("slides/slide2.xml", ""),
                ("slides/slide3.xml", ' TargetMode="External"' if external else ""),
            ],
        ),
        "ppt/notesSlides/notesSlide3.xml": "<note>No notes</note>",
    }
    for i in range(1, 4):
        parts[f"ppt/slides/slide{i}.xml"] = (
            text
            + (' show="0"' if i == 1 else "")
            + f"><p:cSld><p:spTree><p:sp><a:p><a:r><a:t>段落 {i}</a:t></a:r></a:p>"
            "</p:sp></p:spTree></p:cSld></p:sld>"
        )
    return archive(parts)


def workbook():
    ns = NS + "spreadsheetml/2006/main"
    return archive(
        {
            "xl/workbook.xml": f'<workbook xmlns="{ns}" xmlns:r="{REL}">'
            '<sheets><sheet name="清单" r:id="rId1"/>'
            '<sheet name="草稿" state="veryHidden" r:id="rId2"/></sheets></workbook>',
            "xl/_rels/workbook.xml.rels": links(
                "worksheet", [("worksheets/sheet1.xml", ""), ("worksheets/sheet2.xml", "")]
            ),
            "xl/sharedStrings.xml": f'<sst xmlns="{ns}"><si><r><t>玫</t></r><r><t>瑰</t></r></si>'
            "<si><t>未引用文本</t></si></sst>",
            "xl/worksheets/sheet1.xml": f'<worksheet xmlns="{ns}"><cols><col min="2" max="2" hidden="1"/></cols>'
            '<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>9123</v></c>'
            '<c r="C1" t="b"><v>1</v></c><c r="E1"><f>10+7</f><v>19</v></c></row>'
            '<row r="2" hidden="true"><c r="A2"><v>91</v></c></row></sheetData></worksheet>',
            "xl/worksheets/sheet2.xml": f'<worksheet xmlns="{ns}"><sheetData><row><c><v>251</v></c></row>'
            "</sheetData></worksheet>",
        }
    )


valid = "<w:r><w:t>A &amp; 正文</w:t></w:r>"
print(
    json.dumps(
        {
            "word": word(
                valid
                + "<w:del><w:r><w:t>删除</w:t></w:r></w:del>"
                + "<w:r><w:rPr><w:vanish/></w:rPr><w:t>隐藏</w:t></w:r>"
            ),
            "slides": slides(),
            "external": slides(True),
            "workbook": workbook(),
            "macro": word(valid, **{"word/vbaProject.bin": "inert"}),
            "dtd": word(valid, "<!DOCTYPE root>"),
            "large": word("<w:r><w:t>" + "a" * 42001 + "</w:t></w:r>"),
            "oversized": word(valid + " " * 2200000),
        }
    )
)
