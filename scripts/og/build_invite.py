import zlib, base64, json
from PIL import Image, ImageFont, ImageDraw
F='fonts/node_modules/@fontsource/'
BG=(27,28,31); GOLD=(232,178,61); WHITE=(237,234,227); RED=(255,77,61); GREY=(138,144,154)
im=Image.open('og-invite-bg.png').convert('RGB')
q=im.quantize(colors=185, method=Image.Quantize.MEDIANCUT)
pal=q.getpalette()[:555]
px=list(q.getdata())
# the flat area the names are drawn on: one exact background colour
bgi=min(range(185), key=lambda i: sum((pal[i*3+c]-BG[c])**2 for c in range(3)))
pal[bgi*3:bgi*3+3]=list(BG)
W,H=im.size
X0,Y0,X1,Y1=50,112,710,610
for y in range(Y0,Y1):
    for x in range(X0,X1): px[y*W+x]=bgi
def ramp(col): return [round(BG[c]+(col[c]-BG[c])*k/15) for k in range(1,16) for c in range(3)]
pal+=ramp(GOLD)+ramp(WHITE)+ramp(RED)+ramp(GREY)  # gold 185.., white 200.., red 215.., grey 230..244
fonts={}
def atlas(name,path,size,chars):
    f=ImageFont.truetype(path,size); g={}; data=bytearray()
    for ch in chars:
        adv=f.getlength(ch); bb=f.getbbox(ch,anchor='ls')
        w,h=max(0,bb[2]-bb[0]),max(0,bb[3]-bb[1])
        if w and h:
            gi=Image.new('L',(w,h)); ImageDraw.Draw(gi).text((-bb[0],-bb[1]),ch,font=f,fill=255,anchor='ls')
            off=len(data); data+=bytes(round(v*15/255) for v in gi.getdata())
        else: off=0
        g[ch]=[round(adv,1),bb[0],bb[1],w,h,off]
    fonts[name]={'g':g,'d':base64.b64encode(zlib.compress(bytes(data),9)).decode()}
up=''.join(chr(c) for c in range(32,127) if not ('a'<=chr(c)<='z'))
asc=''.join(chr(c) for c in range(32,127))
for s in (200,160,120,92,70): atlas('b%d'%s, F+'big-shoulders-display/files/big-shoulders-display-latin-700-normal.woff', s, up)
atlas('s38', F+'space-grotesk/files/space-grotesk-latin-700-normal.woff', 38, asc)
atlas('l84', F+'big-shoulders-display/files/big-shoulders-display-latin-800-normal.woff', 104, 'TOALHQ ')
atlas('m21', F+'ibm-plex-mono/files/ibm-plex-mono-latin-600-normal.woff', 21, asc)
out={'w':W,'h':H,'bg':base64.b64encode(zlib.compress(bytes(px),9)).decode(),'pal':base64.b64encode(bytes(pal)).decode(),'f':fonts}
js='const OG_INV = '+json.dumps(out,separators=(',',':'))+';\n'
open('ogi.js','w').write(js); print(len(js))
