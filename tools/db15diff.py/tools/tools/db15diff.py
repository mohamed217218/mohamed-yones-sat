#!/usr/bin/env python3
"""db15diff — يقارن ملفَي قنوات db15 ويقول بالظبط أي بايتات اتغيرت.

    python3 db15diff.py الأصلي.bin الجديد.bin

بيشتغل على التركيبين المدعومين (32/88 و 24/36/36/92)، ويقارن:
الهيدر · جدول الأقمار · جدول الترددات · سجلات القنوات (بايت بايت)،
وبيصنّف كل فرق على المنطقة اللي هو فيها جوه السجل.
"""
import sys, struct, collections

def u32(d, o): return struct.unpack_from('<I', d, o)[0]
def u16(d, o): return struct.unpack_from('<H', d, o)[0]

# مناطق سجل القناة حسب التركيب
FIELDS = {
    'A': [(0, 3, 'flags(0-2)'), (3, 44, 'name'), (44, 46, 'tpIndex'), (46, 48, 'SID'),
          (48, 56, 'unknown 48-55'), (56, 64, 'videoPID'), (64, 72, 'audioPID'),
          (72, 88, 'unknown 72-87')],
    'B': [(0, 1, 'flag0'), (1, 2, 'flag1 (TV/Radio)'), (2, 44, 'name'), (44, 46, 'tpIndex'),
          (46, 48, 'SID'), (48, 56, 'unknown 48-55'), (56, 64, 'videoPID'),
          (64, 72, 'audioPID'), (72, 88, 'unknown 72-87'), (88, 92, 'tail 88-91')],
}

def field_of(lay, off):
    for a, b, nm in FIELDS[lay]:
        if a <= off < b:
            return nm
    return '?%d' % off

def parse(path):
    d = open(path, 'rb').read()
    if d[:4] != b'db15':
        raise SystemExit('%s: مش ملف db15' % path)
    if len(d) < 0x40:
        raise SystemExit('%s: الملف صغير جداً' % path)
    nTP, nTV, nRadio, nSat = [u32(d, 8 + 4 * i) for i in range(4)]
    total = nTV + nRadio
    if nSat > 0 and len(d) == 24 + 36 * nSat + 36 * nTP + 92 * total:
        lay = 'B'
    else:
        lay = 'A'
    chRec = 88 if lay == 'A' else 92
    tpRec = 32 if lay == 'A' else 36
    satRec = 0 if lay == 'A' else 36
    chanStart = len(d) - chRec * total
    tpStart = chanStart - tpRec * nTP
    satStart = tpStart - satRec * nSat
    if chanStart < 0 or tpStart < 0 or satStart < 0:
        raise SystemExit('%s: مقاسات الملف مش مظبوطة' % path)
    return dict(path=path, d=d, nTP=nTP, nTV=nTV, nRadio=nRadio, nSat=nSat, total=total,
                lay=lay, chRec=chRec, tpRec=tpRec, satRec=satRec,
                chanStart=chanStart, tpStart=tpStart, satStart=satStart)

def decode(b):
    return bytes(b).decode('iso-8859-6', 'replace')

def ch_name(P, i):
    L = P['lay']
    off = P['chanStart'] + P['chRec'] * i + (3 if L == 'A' else 2)
    ln = 41 if L == 'A' else 42
    raw = bytearray()
    for k in range(ln):
        b = P['d'][off + k]
        if b == 0:
            break
        raw.append(b)
    if L == 'B':
        j = 0
        while j < len(raw) and raw[j] < 0x20:
            j += 1
        raw = raw[j:]
    return decode(raw)

def ch_key(P, i):
    o = P['chanStart'] + P['chRec'] * i
    return (ch_name(P, i), u16(P['d'], o + 44), u16(P['d'], o + 46))

def tp_name(P, i):
    o = P['tpStart'] + P['tpRec'] * i
    raw = bytearray()
    for k in range(16):
        b = P['d'][o + k]
        if b == 0:
            break
        raw.append(b)
    return decode(raw)

def sat_name(P, i):
    if P['lay'] == 'A':
        return '(مفيش جدول أقمار)'
    o = P['satStart'] + 36 * i + 5
    raw = bytearray()
    for k in range(19):
        b = P['d'][o + k]
        if b == 0:
            break
        raw.append(b)
    return decode(raw)

def region_diffs(a, b, start, end, label, out, limit=20):
    """فروق بايت-بايت في منطقة متجاورة"""
    n = 0
    for o in range(start, min(end, len(a), len(b))):
        if a[o] != b[o]:
            n += 1
            if n <= limit:
                out.append('    %s @ +%d: 0x%02x → 0x%02x' % (label, o - start, a[o], b[o]))
    if n > limit:
        out.append('    ... و %d بايت كمان في %s' % (n - limit, label))
    return n

def main(argv):
    if len(argv) < 3:
        raise SystemExit('الاستخدام: python3 db15diff.py الأصلي.bin الجديد.bin')
    A = parse(argv[1]); B = parse(argv[2])
    print('الأول : %s — تركيب %s · %d بايت · %d قمر · %d تردد · %d قناة'
          % (A['path'], A['lay'], len(A['d']), A['nSat'], A['nTP'], A['total']))
    print('التاني: %s — تركيب %s · %d بايت · %d قمر · %d تردد · %d قناة'
          % (B['path'], B['lay'], len(B['d']), B['nSat'], B['nTP'], B['total']))
    if A['lay'] != B['lay']:
        print('\n⚠ التركيبين مختلفين — المقارنة مش هتبقى بايت-ببايت.')
        return 1
    if A['d'] == B['d']:
        print('\nمفيش أي فرق — الملفان متطابقين بايت-ببايت.')
        return 0

    L = A['lay']
    hits = collections.Counter()          # (منطقة, إزاحة جوه المنطقة, قديم, جديد)
    per_channel = []                      # (index, اسم, [(منطقة, إزاحة, قديم, جديد)])
    regions_touched = collections.Counter()

    # 1) الهيدر
    print('\n[الهيدر]')
    hdr_end = min(A['satStart'] if L == 'B' else A['tpStart'], 0x40)
    hdr_lines = []
    for name, off in (('count@0x04', 4), ('nTP@0x08', 8), ('nTV@0x0C', 12),
                      ('nRadio@0x10', 16), ('nSat@0x14', 20)):
        if off + 4 <= len(A['d']) and off + 4 <= len(B['d']):
            va, vb = u32(A['d'], off), u32(B['d'], off)
            if va != vb:
                hdr_lines.append('    %s: %d → %d' % (name, va, vb))
    rest = region_diffs(A['d'], B['d'], 0x18 if L == 'B' else 0, hdr_end,
                        'header', hdr_lines)
    print('\n'.join(hdr_lines) if hdr_lines else '    مفيش فرق في الأعداد')
    if rest and not hdr_lines:
        print('    في %d بايت تاني مختلف في الهيدر' % rest)

    # 2) جدول الأقمار
    if L == 'B':
        print('\n[جدول الأقمار]')
        changed = 0
        for i in range(min(A['nSat'], B['nSat'])):
            oa = A['satStart'] + 36 * i
            ob = B['satStart'] + 36 * i
            if A['d'][oa:oa + 36] != B['d'][ob:ob + 36]:
                changed += 1
                print('    قمر #%d "%s": %d بايت مختلف' % (
                    i, sat_name(A, i),
                    sum(1 for k in range(36) if A['d'][oa + k] != B['d'][ob + k])))
        if not changed:
            print('    مفيش فرق')

    # 3) جدول الترددات
    print('\n[جدول الترددات]')
    tch = 0
    for i in range(min(A['nTP'], B['nTP'])):
        oa = A['tpStart'] + A['tpRec'] * i
        ob = B['tpStart'] + B['tpRec'] * i
        ra, rb = A['d'][oa:oa + A['tpRec']], B['d'][ob:ob + B['tpRec']]
        if ra != rb:
            tch += 1
            if tch <= 10:
                diffs = ['+%d: 0x%02x→0x%02x' % (k, ra[k], rb[k]) for k in range(len(ra)) if ra[k] != rb[k]]
                print('    تردد #%d "%s": %s' % (i, tp_name(A, i), ' '.join(diffs)))
    print('    %s' % ('مفيش فرق' if not tch else '%d تردد فيه فرق' % tch))

    # 4) سجلات القنوات
    print('\n[سجلات القنوات]')
    same_order = (A['total'] == B['total'] and A['chanStart'] == B['chanStart'])
    if same_order:
        pairs = [(i, i) for i in range(A['total'])]
    else:
        index_b = {}
        for j in range(B['total']):
            index_b.setdefault(ch_key(B, j), []).append(j)
        pairs = []
        for i in range(A['total']):
            lst = index_b.get(ch_key(A, i))
            if lst:
                pairs.append((i, lst.pop(0)))
            else:
                print('    اتشالت/اتغيّر اسم القناة #%d "%s"' % (i, ch_name(A, i)))
        used = set(j for _, j in pairs)
        for j in range(B['total']):
            if j not in used:
                print('    اتضافت القناة #%d "%s"' % (j, ch_name(B, j)))

    for i, j in pairs:
        oa = A['chanStart'] + A['chRec'] * i
        ob = B['chanStart'] + B['chRec'] * j
        ra, rb = A['d'][oa:oa + A['chRec']], B['d'][ob:ob + B['chRec']]
        if ra == rb:
            continue
        diffs = []
        for k in range(A['chRec']):
            if ra[k] != rb[k]:
                f = field_of(L, k)
                hits[(f, k - dict((nm, a) for a, b, nm in FIELDS[L])[f], ra[k], rb[k])] += 1
                regions_touched[f] += 1
                diffs.append((f, k, ra[k], rb[k]))
        per_channel.append((i, ch_name(A, i), diffs))

    print('    %d قناة فيها فرق من %d' % (len(per_channel), A['total']))
    for i, nm, diffs in per_channel[:40]:
        print('    #%d "%s"' % (i, nm))
        for f, k, va, vb in diffs:
            print('        %-16s +%-2d  0x%02x → 0x%02x' % (f, k, va, vb))
    if len(per_channel) > 40:
        print('    ... و %d قناة كمان' % (len(per_channel) - 40))

    # 5) الملخص
    print('\n[الملخص]')
    print('    المناطق اللي اتغيّرت: ' + (', '.join('%s (%d بايت)' % (k, v)
          for k, v in regions_touched.most_common()) or 'مفيش'))
    for (f, off, va, vb), n in hits.most_common(20):
        print('    %-16s +%-2d  0x%02x → 0x%02x   في %d قناة' % (f, off, va, vb, n))
    # حكم سريع
    only_flags = all(f.startswith('flag') for f in regions_touched)
    if not regions_touched:
        print('\n    مفيش أي فرق جوه سجلات القنوات — الفروق اللي فوق في الهيدر/الجداول بس.')
    elif only_flags:
        print('\n    ✔ كل الفروق في بايتات الأعلام بس — مفيش أي تغيير في +48..+55 ولا في آخر 4 بايت.')
    elif regions_touched:
        print('\n    ⚠ فيه فروق بره بايتات الأعلام: ' + ', '.join(regions_touched))
    return 0

if __name__ == '__main__':
    sys.exit(main(sys.argv))
