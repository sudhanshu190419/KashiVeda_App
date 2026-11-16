const fs = require('fs');

const W = 390;
const cx = W / 2;
const crestH = 26;
const flatBarH = 64;
const bottomInset = 16;
const totalH = flatBarH + crestH + bottomInset;

const bgColor = "#FFFDF8";
const borderColor = "#EFE3D5";
const activeColor = "#C45A04";
const inactiveColor = "#3A2E26";
const haloGold = "#DE9234";
const haloJewel = "#CC7318";

const cornerRadius = 24;
const domeRadius = 38;
const domeApexY = 8.5;
const haloApexY = 3.5;
const cyBtn = 36;

// SVG curved shell with central upward dome
const pathData = `
  M 0,${crestH + cornerRadius}
  Q 0,${crestH} ${cornerRadius},${crestH}
  L ${cx - domeRadius},${crestH}
  C ${cx - 24},${crestH} ${cx - 16},${domeApexY} ${cx},${domeApexY}
  C ${cx + 16},${domeApexY} ${cx + 24},${crestH} ${cx + domeRadius},${crestH}
  L ${W - cornerRadius},${crestH}
  Q ${W},${crestH} ${W},${crestH + cornerRadius}
  L ${W},${totalH}
  L 0,${totalH}
  Z
`;

const haloPath = `M ${cx - 44},${crestH - 3.5} C ${cx - 24},${haloApexY} ${cx + 24},${haloApexY} ${cx + 44},${crestH - 3.5}`;

const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  body {
    margin: 0;
    padding: 30px;
    background: #F5EFE6;
    display: flex;
    justify-content: center;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  .container {
    width: ${W}px;
    position: relative;
    box-shadow: 0 4px 20px rgba(0,0,0,0.08);
  }
  .kundli-btn {
    position: absolute;
    left: ${cx - 23}px;
    top: ${cyBtn - 23}px;
    width: 46px;
    height: 46px;
    border-radius: 23px;
    background: #FFFDF8;
    border: 1.5px solid #DE8A3A;
    display: flex;
    align-items: center;
    justify-content: center;
    box-shadow: 0 4px 8px rgba(140, 60, 4, 0.25);
    z-index: 10;
  }
  .kundli-inner {
    width: 40px;
    height: 40px;
    border-radius: 20px;
    background: linear-gradient(180deg, #D96B1C 0%, #B84B08 100%);
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .tabs-row {
    position: absolute;
    left: 0;
    right: 0;
    top: ${crestH}px;
    height: ${flatBarH}px;
    display: flex;
    align-items: flex-start;
    justify-content: space-around;
    z-index: 5;
  }
  .tab-item {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: flex-start;
    padding-top: 6px;
    font-size: 11.5px;
    font-weight: 500;
    color: ${inactiveColor};
  }
  .tab-icon {
    width: 28px;
    height: 28px;
    display: flex;
    align-items: center;
    justify-content: center;
    margin-bottom: 5px;
  }
  .tab-item.kundli {
    color: ${activeColor};
    font-weight: 700;
  }
  .tab-item.kundli .kundli-spacer {
    height: 33px;
  }
</style>
</head>
<body>
<div class="container" style="height: ${totalH}px;">
  <svg width="${W}" height="${totalH}" style="position:absolute;left:0;top:0;">
    <!-- Corner filigrees -->
    <path d="M 6,36 C 14,34 22,42 16,50 C 26,44 32,56 22,66 C 14,60 10,48 6,36 Z" fill="#F2E4D4" opacity="0.28" />
    <path d="M ${W - 6},36 C ${W - 14},34 ${W - 22},42 ${W - 16},50 C ${W - 26},44 ${W - 32},56 ${W - 22},66 C ${W - 14},60 ${W - 10},48 ${W - 6},36 Z" fill="#F2E4D4" opacity="0.28" />

    <!-- Navbar white body with dome -->
    <path d="${pathData}" fill="${bgColor}" stroke="${borderColor}" stroke-width="1" />

    <!-- Sacred Golden / Orange Halo Arc directly crowning the dome crest (UPON the white dome line) -->
    <path d="${haloPath}" stroke="${haloGold}" stroke-width="1.8" fill="none" stroke-linecap="round" />
    <circle cx="${cx}" cy="${haloApexY - 0.5}" r="1.3" fill="${haloJewel}" />
  </svg>

  <div class="kundli-btn">
    <div class="kundli-inner">
      <svg width="25" height="25" viewBox="0 0 28 28" fill="none">
        <rect x="2" y="2" width="24" height="24" rx="2.2" stroke="#FFF7EE" stroke-width="1.8" fill="none" />
        <line x1="2" y1="2" x2="26" y2="26" stroke="#FFF7EE" stroke-width="1.8" />
        <line x1="26" y1="2" x2="2" y2="26" stroke="#FFF7EE" stroke-width="1.8" />
        <polygon points="14,2 26,14 14,26 2,14" stroke="#FFF7EE" stroke-width="1.8" fill="none" />
      </svg>
    </div>
  </div>

  <div class="tabs-row">
    <div class="tab-item">
      <div class="tab-icon">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M 3.5 11 L 11.15 4.3 C 11.65 3.9 12.35 3.9 12.85 4.3 L 20.5 11 V 19.5 C 20.5 20.3 19.8 21 19 21 H 5 C 4.2 21 3.5 20.3 3.5 19.5 V 11 Z" stroke="${inactiveColor}" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"/><path d="M 9.5 21 V 15 C 9.5 13.6 10.6 12.5 12 12.5 C 13.4 12.5 14.5 13.6 14.5 15 V 21" stroke="${inactiveColor}" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </div>
      <span>Home</span>
    </div>
    <div class="tab-item">
      <div class="tab-icon">
        <svg width="28" height="24" viewBox="0 0 32 24" fill="none"><path d="M 16 2.5 C 13.2 6.5 12 11.5 16 19 C 20 11.5 18.8 6.5 16 2.5 Z" stroke="${inactiveColor}" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"/><path d="M 14.5 18.5 C 10.5 17.5 6.2 12.5 7.5 7.5 C 9.5 7.5 12 9 13.5 11" stroke="${inactiveColor}" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"/><path d="M 17.5 18.5 C 21.5 17.5 25.8 12.5 24.5 7.5 C 22.5 7.5 20 9 18.5 11" stroke="${inactiveColor}" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"/><path d="M 8.5 16.5 C 5 16.5 2 15 2 13.5 C 2.5 12.5 5.5 11.5 7.5 11.5" stroke="${inactiveColor}" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"/><path d="M 23.5 16.5 C 27 16.5 30 15 30 13.5 C 29.5 12.5 26.5 11.5 24.5 11.5" stroke="${inactiveColor}" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"/><path d="M 7 19.5 C 11.5 22.5 20.5 22.5 25 19.5" stroke="${inactiveColor}" stroke-width="1.85" stroke-linecap="round"/></svg>
      </div>
      <span>Pujas</span>
    </div>
    <div class="tab-item kundli">
      <div class="kundli-spacer"></div>
      <span>Kundli</span>
    </div>
    <div class="tab-item">
      <div class="tab-icon">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none"><rect x="3" y="5" width="18" height="15.5" rx="3.5" stroke="${inactiveColor}" stroke-width="1.85"/><line x1="7.5" y1="2.5" x2="7.5" y2="5.5" stroke="${inactiveColor}" stroke-width="1.85" stroke-linecap="round"/><line x1="16.5" y1="2.5" x2="16.5" y2="5.5" stroke="${inactiveColor}" stroke-width="1.85" stroke-linecap="round"/><line x1="3" y1="9.5" x2="21" y2="9.5" stroke="${inactiveColor}" stroke-width="1.5"/><circle cx="7.5" cy="13" r="1.15" fill="${inactiveColor}"/><circle cx="12" cy="13" r="1.15" fill="${inactiveColor}"/><circle cx="16.5" cy="13" r="1.15" fill="${inactiveColor}"/><circle cx="7.5" cy="16.5" r="1.15" fill="${inactiveColor}"/><circle cx="12" cy="16.5" r="1.15" fill="${inactiveColor}"/><circle cx="16.5" cy="16.5" r="1.15" fill="${inactiveColor}"/></svg>
      </div>
      <span>My Pujas</span>
    </div>
    <div class="tab-item">
      <div class="tab-icon">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="7.5" r="4.2" stroke="${inactiveColor}" stroke-width="1.85"/><path d="M 4.5 19.5 C 4.5 15.5 7.8 13.2 12 13.2 C 16.2 13.2 19.5 15.5 19.5 19.5" stroke="${inactiveColor}" stroke-width="1.85" stroke-linecap="round"/><line x1="4.5" y1="19.5" x2="19.5" y2="19.5" stroke="${inactiveColor}" stroke-width="1.85" stroke-linecap="round"/></svg>
      </div>
      <span>Account</span>
    </div>
  </div>
</div>
</body>
</html>
`;

fs.writeFileSync('C:/Projects/KashiVeda/scratch/navbar_preview2.html', html);
console.log('HTML written successfully');
