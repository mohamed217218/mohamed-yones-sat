#!/usr/bin/env python3
"""يبني index.html (ملف واحد) من app.html + core.js
   الاستخدام: python3 build.py
"""
import re, pathlib, sys

here = pathlib.Path(__file__).parent
app = (here / 'app.html').read_text(encoding='utf-8')
core = (here / 'core.js').read_text(encoding='utf-8')

marker = '<script src="core.js"></script>'
if marker not in app:
    sys.exit('app.html must contain: ' + marker)

out = app.replace(marker, '<script>\n' + core + '\n</script>')
(here / 'index.html').write_text(out, encoding='utf-8')
print('index.html written:', len(out.encode('utf-8')), 'bytes')
