#!/usr/bin/env python3
W, H = 1800, 1100

BG = (8, 21, 39)
CARD = (14, 52, 84)
BORDER = (44, 107, 150)
TEXT = (214, 235, 255)
SUBTEXT = (170, 208, 235)
ARROW = (126, 200, 255)
ACCENT = (133, 240, 192)

canvas = [[list(BG) for _ in range(W)] for _ in range(H)]

FONT = {
'A':['01110','10001','10001','11111','10001','10001','10001'],
'B':['11110','10001','10001','11110','10001','10001','11110'],
'C':['01110','10001','10000','10000','10000','10001','01110'],
'D':['11110','10001','10001','10001','10001','10001','11110'],
'E':['11111','10000','10000','11110','10000','10000','11111'],
'F':['11111','10000','10000','11110','10000','10000','10000'],
'G':['01110','10001','10000','10111','10001','10001','01110'],
'H':['10001','10001','10001','11111','10001','10001','10001'],
'I':['11111','00100','00100','00100','00100','00100','11111'],
'J':['00111','00010','00010','00010','10010','10010','01100'],
'K':['10001','10010','10100','11000','10100','10010','10001'],
'L':['10000','10000','10000','10000','10000','10000','11111'],
'M':['10001','11011','10101','10001','10001','10001','10001'],
'N':['10001','11001','10101','10011','10001','10001','10001'],
'O':['01110','10001','10001','10001','10001','10001','01110'],
'P':['11110','10001','10001','11110','10000','10000','10000'],
'Q':['01110','10001','10001','10001','10101','10010','01101'],
'R':['11110','10001','10001','11110','10100','10010','10001'],
'S':['01111','10000','10000','01110','00001','00001','11110'],
'T':['11111','00100','00100','00100','00100','00100','00100'],
'U':['10001','10001','10001','10001','10001','10001','01110'],
'V':['10001','10001','10001','10001','10001','01010','00100'],
'W':['10001','10001','10001','10001','10101','11011','10001'],
'X':['10001','10001','01010','00100','01010','10001','10001'],
'Y':['10001','10001','01010','00100','00100','00100','00100'],
'Z':['11111','00001','00010','00100','01000','10000','11111'],
'0':['01110','10001','10011','10101','11001','10001','01110'],
'1':['00100','01100','00100','00100','00100','00100','01110'],
'2':['01110','10001','00001','00010','00100','01000','11111'],
'3':['11110','00001','00001','01110','00001','00001','11110'],
'4':['00010','00110','01010','10010','11111','00010','00010'],
'5':['11111','10000','10000','11110','00001','00001','11110'],
'6':['01110','10000','10000','11110','10001','10001','01110'],
'7':['11111','00001','00010','00100','01000','01000','01000'],
'8':['01110','10001','10001','01110','10001','10001','01110'],
'9':['01110','10001','10001','01111','00001','00001','01110'],
':':['00000','00100','00100','00000','00100','00100','00000'],
'-':['00000','00000','00000','11111','00000','00000','00000'],
'.':['00000','00000','00000','00000','00000','00110','00110'],
',':['00000','00000','00000','00000','00110','00110','00100'],
'/':['00001','00010','00100','01000','10000','00000','00000'],
'>':['10000','01000','00100','00010','00100','01000','10000'],
'%':['11001','11010','00100','01000','10110','00110','00000'],
'(':['00010','00100','01000','01000','01000','00100','00010'],
')':['01000','00100','00010','00010','00010','00100','01000'],
' ':["00000","00000","00000","00000","00000","00000","00000"],
'_':['00000','00000','00000','00000','00000','00000','11111'],
}

def px(x, y, c):
    if 0 <= x < W and 0 <= y < H:
        canvas[y][x][0], canvas[y][x][1], canvas[y][x][2] = c


def rect(x, y, w, h, fill, border=None, bw=2):
    for yy in range(y, y + h):
        if yy < 0 or yy >= H:
            continue
        row = canvas[yy]
        for xx in range(x, x + w):
            if 0 <= xx < W:
                row[xx][0], row[xx][1], row[xx][2] = fill
    if border:
        for i in range(bw):
            for xx in range(x, x + w):
                px(xx, y + i, border)
                px(xx, y + h - 1 - i, border)
            for yy in range(y, y + h):
                px(x + i, yy, border)
                px(x + w - 1 - i, yy, border)


def line(x1, y1, x2, y2, c, t=2):
    dx = abs(x2 - x1)
    dy = -abs(y2 - y1)
    sx = 1 if x1 < x2 else -1
    sy = 1 if y1 < y2 else -1
    err = dx + dy
    x, y = x1, y1
    while True:
        for ox in range(-t, t + 1):
            for oy in range(-t, t + 1):
                px(x + ox, y + oy, c)
        if x == x2 and y == y2:
            break
        e2 = 2 * err
        if e2 >= dy:
            err += dy
            x += sx
        if e2 <= dx:
            err += dx
            y += sy


def arrow(x1, y1, x2, y2, c):
    line(x1, y1, x2, y2, c, 2)
    if abs(x2 - x1) > abs(y2 - y1):
        d = 12 if x2 >= x1 else -12
        line(x2, y2, x2 - d, y2 - 7, c, 2)
        line(x2, y2, x2 - d, y2 + 7, c, 2)
    else:
        d = 12 if y2 >= y1 else -12
        line(x2, y2, x2 - 7, y2 - d, c, 2)
        line(x2, y2, x2 + 7, y2 - d, c, 2)


def text(s, x, y, c=TEXT, scale=2, spacing=2):
    cx = x
    s = s.upper()
    for ch in s:
        glyph = FONT.get(ch, FONT[' '])
        for gy, row in enumerate(glyph):
            for gx, bit in enumerate(row):
                if bit == '1':
                    for sy in range(scale):
                        for sx in range(scale):
                            px(cx + gx * scale + sx, y + gy * scale + sy, c)
        cx += 5 * scale + spacing

# panels
rect(60, 40, 1680, 100, (6, 32, 58), BORDER)
rect(70, 170, 420, 220, CARD, BORDER)
rect(540, 170, 520, 300, CARD, BORDER)
rect(1110, 170, 620, 340, CARD, BORDER)
rect(70, 460, 560, 300, CARD, BORDER)
rect(670, 540, 520, 220, CARD, BORDER)
rect(1230, 540, 500, 260, CARD, BORDER)
rect(70, 820, 1660, 230, CARD, BORDER)

# title
text('OPTIONS PORTFOLIO MONITOR - FULL ARCHITECTURE', 95, 70, TEXT, 3, 3)
text('CALM DASHBOARD V2 DATA FLOW', 95, 112, SUBTEXT, 2, 2)

# block 1
text('1 DATA INGESTION LAYER', 95, 200, TEXT, 2, 2)
text('- OAUTH REFRESH AND LEGACY SESSION', 95, 235, SUBTEXT, 2, 2)
text('- BALANCES AND OPEN OPTION POSITIONS', 95, 263, SUBTEXT, 2, 2)
text('- GREEKS DTE PL EARNINGS METRICS', 95, 291, SUBTEXT, 2, 2)
text('SOURCE TASTYTRADE API', 95, 336, ACCENT, 2, 2)

# block 2
text('2 NORMALIZATION AND ENRICHMENT', 565, 200, TEXT, 2, 2)
text('- STRATEGY INFERENCE AND POSITION IDS', 565, 235, SUBTEXT, 2, 2)
text('- COMPUTE TOUCH BPR DRAWDOWN BUCKETS', 565, 263, SUBTEXT, 2, 2)
text('- RULE METADATA DEFAULTS INJECTED', 565, 291, SUBTEXT, 2, 2)
text('TIER GROUP BLOCKS_PORTFOLIO_GREEN', 585, 319, SUBTEXT, 2, 2)
text('DEFAULT_VISIBILITY COOLDOWN DEDUPE_KEY', 585, 347, SUBTEXT, 2, 2)
text('ENGINE SERVER/SRC/LIB/RULEENGINE.JS', 565, 395, ACCENT, 2, 2)

# block 3
text('3 RULE EVALUATION ENGINE', 1135, 200, TEXT, 2, 2)
text('- RISK MAINTENANCE INFO RULE GROUPS', 1135, 235, SUBTEXT, 2, 2)
text('- DYNAMIC TOUCH BRANCHES BY DTE', 1135, 263, SUBTEXT, 2, 2)
text('- TICKER STATUS MAP', 1135, 291, SUBTEXT, 2, 2)
text('ACT_NOW RED PREPARE ORANGE WATCH YELLOW', 1155, 319, SUBTEXT, 2, 2)
text('- PORTFOLIO OVERRIDE FROM RISK TIERS', 1135, 347, SUBTEXT, 2, 2)
text('CONFIG SERVER/SRC/CONFIG/RULESET.JSON', 1135, 407, ACCENT, 2, 2)

# block 4
text('4 ALERT NOISE CONTROL', 95, 490, TEXT, 2, 2)
text('- DEDUPE BY DEDUPE_KEY ACROSS POSITIONS', 95, 525, SUBTEXT, 2, 2)
text('- COOLDOWN MEMORY 24H DEFAULT', 95, 553, SUBTEXT, 2, 2)
text('- ESCALATION BYPASS WATCH PREPARE ACT_NOW', 95, 581, SUBTEXT, 2, 2)
text('- DEFAULT DASHBOARD POLICY', 95, 609, SUBTEXT, 2, 2)
text('SHOW RISK ACT_NOW PREPARE', 115, 637, SUBTEXT, 2, 2)
text('COLLAPSE MAINTENANCE HIDE INFO', 115, 665, SUBTEXT, 2, 2)
text('STATE SERVER/SRC/LIB/ENGINESTATE.JSON', 95, 710, ACCENT, 2, 2)

# block 5
text('5 HEALTH SCORE AND DRIVERS', 695, 570, TEXT, 2, 2)
text('- CATEGORY CAPS WORST HIT ONLY', 695, 605, SUBTEXT, 2, 2)
text('BPR25 DELTA20 THETA15 ACT_NOW40', 715, 633, SUBTEXT, 2, 2)
text('CONCENTRATION10 MAINTENANCE5', 715, 661, SUBTEXT, 2, 2)
text('- SCORE BANDS GREEN YELLOW ORANGE RED', 695, 689, SUBTEXT, 2, 2)

# block 6
text('6 ACTION QUEUE PRIORITY', 1255, 570, TEXT, 2, 2)
text('1 CAPITAL', 1255, 605, SUBTEXT, 2, 2)
text('2 GAMMA', 1255, 633, SUBTEXT, 2, 2)
text('3 EVENT', 1255, 661, SUBTEXT, 2, 2)
text('4 DIRECTIONAL', 1255, 689, SUBTEXT, 2, 2)
text('5 THETA', 1255, 717, SUBTEXT, 2, 2)
text('6 MAINTENANCE', 1255, 745, SUBTEXT, 2, 2)

# block 7
text('7 API AND REACT DASHBOARD', 95, 850, TEXT, 2, 2)
text('- OUTPUT ACCOUNT HEALTH ALERTS ACTION_QUEUE TICKERS', 95, 885, SUBTEXT, 2, 2)
text('- REFRESH EVERY 1 MINUTE PLUS MANUAL REFRESH BUTTON', 95, 913, SUBTEXT, 2, 2)
text('- ENGLISH LABELS COLORS TOOLTIPS FOR RECOMMENDATIONS', 95, 941, SUBTEXT, 2, 2)
text('- CALM VIEW SURFACES ACT_NOW AND PREPARE FIRST', 95, 969, SUBTEXT, 2, 2)
text('CLIENT SRC/APP.JSX AND COMPONENTS', 95, 1009, ACCENT, 2, 2)

# arrows
arrow(490, 280, 540, 280, ARROW)
arrow(1060, 320, 1110, 320, ARROW)
arrow(350, 390, 350, 460, ARROW)
arrow(880, 470, 880, 540, ARROW)
arrow(1380, 510, 1490, 540, ARROW)
arrow(350, 760, 350, 820, ARROW)
arrow(1180, 760, 1180, 820, ARROW)

with open('docs/architecture.ppm', 'w', encoding='utf-8') as f:
    f.write(f'P3\n{W} {H}\n255\n')
    for y in range(H):
        row = canvas[y]
        f.write(' '.join(f'{r} {g} {b}' for r, g, b in row))
        f.write('\n')

print('wrote docs/architecture.ppm')
