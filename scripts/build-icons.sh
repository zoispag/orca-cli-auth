#!/usr/bin/env bash
# Rebuilds icons/*.png from openly licensed logo sets (trademarks stay with their owners) and
# the plugin's own key icon. Sources are pinned; see icons/NOTICE.md. Needs npm, curl and
# ImageMagick 7 (`magick`).
set -euo pipefail
SI_VERSION=16.41.0
LOGOS_SHA=875d71c5a8e4aa90a33f8b3ea15b8945de9cc183    # gilbarbara/logos (CC0)
DEVICON_SHA=32fe1d3b3f36ad11f90ab94f7db59738139c2bf6  # devicons/devicon (MIT)
KARGO_SHA=eb012380068a1e65f65a59885b8e90a1ed58a6a7    # akuity/kargo (Apache-2.0)
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
(cd "$work" && npm pack "simple-icons@$SI_VERSION" --silent >/dev/null && tar xzf simple-icons-*.tgz)

# slug, tile colour, glyph colour
tile() {
  local slug=$1 bg=$2 fg=$3 out=${4:-$1}
  local path
  path=$(sed -E 's/.*<path d="([^"]+)".*/\1/' "$work/package/icons/$slug.svg")
  cat >"$work/$slug.svg" <<SVG
<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
  <rect width="128" height="128" rx="28" fill="#$bg"/>
  <g transform="translate(28 28) scale(3)"><path d="$path" fill="#$fg"/></g>
</svg>
SVG
  magick -background none -density 192 "$work/$slug.svg" -resize 64x64 "icons/$out.png"
}
tile googlecloud 4285F4 FFFFFF
tile vault FFEC6E 000000
tile kubernetes 326CE5 FFFFFF
tile cloudflare F38020 FFFFFF
tile redhatopenshift EE0000 FFFFFF openshift
tile databricks FF3621 FFFFFF

# Full-colour logos on a white tile.
logo_tile() {
  local name=$1 url=$2 ext=${2##*.}
  curl -sSfL -o "$work/$name-src.$ext" "$url"
  magick -background none -density 600 "$work/$name-src.$ext" -trim -resize 92x92 "$work/$name-logo.png"
  magick -size 128x128 xc:none -fill white -stroke "#D9DCE1" -strokewidth 3 -draw "roundrectangle 1,1 126,126 28,28" \
    "$work/$name-logo.png" -gravity center -composite -resize 64x64 "icons/$name.png"
}
logo_tile aws "https://raw.githubusercontent.com/gilbarbara/logos/$LOGOS_SHA/logos/aws.svg"
logo_tile argocd "https://raw.githubusercontent.com/gilbarbara/logos/$LOGOS_SHA/logos/argo-icon.svg"
logo_tile azure "https://raw.githubusercontent.com/gilbarbara/logos/$LOGOS_SHA/logos/microsoft-azure.svg"
logo_tile teleport "https://raw.githubusercontent.com/devicons/devicon/$DEVICON_SHA/icons/teleport/teleport-original.svg"
logo_tile kargo "https://raw.githubusercontent.com/akuity/kargo/$KARGO_SHA/ui/public/kargo-logo-head-only.png"

# The plugin's own icon: a generic key, deliberately no vendor branding.
cat >"$work/key.svg" <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 24 24">
  <rect width="24" height="24" rx="5" fill="#1F2937"/>
  <g transform="translate(2.4 2.4) scale(0.8)" fill="none" stroke="#FBBF24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M15.5 3a5.5 5.5 0 1 0 0 11a5.5 5.5 0 0 0 0-11z M11.6 12.4L3 21 M6 18l2.5 2.5 M8.5 15.5L11 18 M16.5 7.5h.01"/>
  </g>
</svg>
SVG
magick -background none -density 600 "$work/key.svg" -resize 256x256 icons/plugin-icon.png
echo "icons rebuilt"
