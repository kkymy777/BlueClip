const { app, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');
app.whenReady().then(() => {
  const svg = fs.readFileSync(path.join(__dirname, 'icon.svg'), 'utf8');
  const image = nativeImage.createFromDataURL('data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'));
  fs.writeFileSync(path.join(__dirname, 'icon.png'), image.resize({width: 256, height: 256}).toPNG());
  app.quit();
});
