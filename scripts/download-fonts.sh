#!/bin/bash
# Restore the unmodified Google Fonts files covered by fonts/OFL.txt.
set -eu
cd "$(dirname "$0")/../fonts"
revision=d50d12f162efc7bde4ce60f64b03949c56c9f317
while read -r digest path filename; do
  if [ ! -f "$filename" ]; then
    echo "Downloading $filename"
    temp=$(mktemp "./font.XXXXXXXX")
    trap 'rm -f "$temp"' EXIT
    curl --globoff -fsSL "https://raw.githubusercontent.com/google/fonts/$revision/$path" -o "$temp"
    printf '%s  %s\n' "$digest" "$temp" | shasum -a 256 -c -
    chmod 644 "$temp"
    mv "$temp" "$filename"
    trap - EXIT
  fi
  printf '%s  %s\n' "$digest" "$filename" | shasum -a 256 -c -
done <<'FONTS'
fd327daf461db87b44a87def475d251bf03b997f7c07d9680592d75dbbfaad0b ofl/dmmono/DMMono-Medium.ttf DMMono-Medium.ttf
55b4c98f123daebb3ed27947ba47b2af00554fc6284d639a540bcef5e6258ad2 ofl/dmmono/DMMono-Regular.ttf DMMono-Regular.ttf
ef9512f92f6d579e5dc75af59a5a4b1b8b47d2eda89e00b954d44520e5369027 ofl/ebgaramond/EBGaramond[wght].ttf EBGaramond[wght].ttf
7735320abb63a1022d086c938872dae32754db733ecd4dcd402f2a445cbeb43f ofl/encodesans/EncodeSans[wdth,wght].ttf EncodeSans[wdth,wght].ttf
23ded25b447074d00659392bf9b1123d89df55cb07b0ad9bfef3366d199b5fcb ofl/inconsolata/Inconsolata[wdth,wght].ttf Inconsolata[wdth,wght].ttf
29160a80ff49ddcab2c97711247e08b1fab27a484a329ce8b813d820dc559031 ofl/inter/Inter[opsz,wght].ttf Inter[opsz,wght].ttf
b41138c9373112f32abb589cc22e8674b06ed4048b0c513be922bdd26f274440 ofl/literata/Literata[opsz,wght].ttf Literata[opsz,wght].ttf
822a6621ccbe8d97d20ac88c1c41f5615c9c2c202eaa75f272cd452aac6475a7 ofl/lora/Lora[wght].ttf Lora[wght].ttf
bfb7bb691513f12e734dc346c03a03f784912432d7e3fa8e56efcf906fe86b3d ofl/notosans/NotoSans[wdth,wght].ttf NotoSans[wdth,wght].ttf
deaa68141fa5ad21bd17d7c11fa79183ceda19b32e40ff5c33874d42f3636dde ofl/notosansdisplay/NotoSansDisplay[wdth,wght].ttf NotoSansDisplay[wdth,wght].ttf
d7598e12c5dbef095ff8272cfc55da0250bd07fbdecbac8a530b9b277872a134 ofl/roboto/Roboto[wdth,wght].ttf Roboto[wdth,wght].ttf
9b523f7d82593df0107173849ebb8c817471a1df4b4fb2c3cbf40cfd810c8281 ofl/robotoflex/RobotoFlex[GRAD,opsz,slnt,wdth,wght].ttf RobotoFlex-VariableFont.ttf
351ced75f3851806aa6d846b669361521eb1925cfc530396df9c1a1b77061ddb ofl/robotoserif/RobotoSerif[GRAD,opsz,wdth,wght].ttf RobotoSerif[GRAD,opsz,wdth,wght].ttf
042fe2cc0b933e328410d7acbd0aa6a1873dca5aef81875f4bc214b08825c7b9 ofl/sourcesans3/SourceSans3[wght].ttf SourceSans3[wght].ttf
FONTS
