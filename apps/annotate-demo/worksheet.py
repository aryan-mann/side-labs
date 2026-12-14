"""Regenerate the demo fixture with ReportLab. Pass a Vietnamese-capable TTF."""
import sys
from pathlib import Path

from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas
from reportlab.lib.colors import HexColor

target = Path(__file__).parent / 'public' / 'pen-practice.pdf'
target.parent.mkdir(exist_ok=True)
pdfmetrics.registerFont(TTFont('Text', sys.argv[1]))
pdf = Canvas(str(target), pagesize=(612, 792), invariant=True)
pdf.setTitle('Vietnamese | Pen practice')
pdf.setAuthor('Side Labs')
ink, blue, gray = '#192c41', '#315ecc', '#607080'


def text(x, y, value, size=11, color=ink, font='Text'):
    pdf.setFillColor(HexColor(color))
    pdf.setFont(font, size)
    pdf.drawString(x, 792-y, value)


def rule(y, faint=False):
    pdf.setStrokeColor(HexColor('#dbe5ef' if faint else '#b9c9dd'))
    pdf.setLineWidth(.6)
    pdf.setDash([2, 3] if faint else [])
    pdf.line(44, 792-y, 568, 792-y)


def start(n, title, instruction):
    pdf.bookmarkPage(str(n))
    pdf.addOutlineEntry(title, str(n))
    text(44, 43, 'VIETNAMESE     /     WRITING PRACTICE', 9, blue, 'Helvetica-Bold')
    text(523, 43, f'0{n}   /   03', 10, gray)
    text(43, 87, title, 32, ink, 'Times-Bold')
    text(44, 111, instruction, 12, gray)
    rule(133)


start(1, 'Six tones', 'Trace each word in light gray, then write it again. Vary your pen pressure.')
for i, (word, tone) in enumerate([('ma', 'Level'), ('má', 'Rising'), ('mà', 'Falling'),
                                   ('mả', 'Dipping'), ('mã', 'Broken rising'), ('mạ', 'Heavy')]):
    y = 167 + i*98
    text(44, y, f'0{i+1}', 10, blue)
    text(70, y, tone, 12)
    rule(y+32, True)
    rule(y+57)
    text(44, y+57, word, 29)
    for x in (134, 219):
        text(x, y+57, word, 29, '#c5ceda')
text(44, 760, 'Try a light stroke, then a firm one. Lift the tip between marks.', 10, gray)
pdf.showPage()
start(2, 'Everyday phrases', 'Copy each sentence twice. Leave space above the vowels for their tone marks.')
for i, (phrase, meaning) in enumerate([('Xin chào!', 'Hello!'), ('Bạn khỏe không?', 'How are you?'),
                                      ('Cảm ơn bạn.', 'Thank you.'), ('Hẹn gặp lại!', 'See you again!')]):
    y = 175 + i*151
    text(44, y, phrase, 21)
    text(382, y, meaning, 12, gray)
    for dy in (46, 98):
        rule(y+dy-18, True)
        rule(y+dy)
pdf.showPage()
start(3, 'Free practice', 'Try a few loops, a quick signature or a sentence of your own.')
pdf.setFillColor(HexColor('#c7d4e1'))
for x in range(46, 569, 16):
    for y in range(158, 760, 16):
        pdf.circle(x, 792-y, .8, stroke=0, fill=1)
pdf.showPage()
pdf.save()
