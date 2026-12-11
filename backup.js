const path = require('node:path');
const fs = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');

const format = 'blueclip-permanent-backup';
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');

function createBackup(records, readImage) {
  return {
    format, version: 1,
    records: records.filter(item => item.permanent).map(item => {
      const { id, type, createdAt, masked } = item;
      const data = type === 'image'
        ? { png: readImage(item).toString('base64') }
        : { content: item.content };
      return { id, type, createdAt, masked: Boolean(masked), note: item.note || '', ...data };
    })
  };
}

function parseBackup(text, isPng) {
  const backup = JSON.parse(text);
  if (backup?.format !== format || backup.version !== 1 || !Array.isArray(backup.records)) {
    throw new Error('无法识别此 BlueClip 备份文件。');
  }
  return backup.records.map((record, index) => {
    const invalid = () => new Error(`备份中的第 ${index + 1} 条记录格式有误。`);
    if (!record || typeof record.id !== 'string' || !record.id ||
      !['text', 'image'].includes(record.type) || typeof record.createdAt !== 'string' ||
      !Number.isFinite(Date.parse(record.createdAt)) || typeof record.note !== 'string' ||
      typeof record.masked !== 'boolean') throw invalid();
    const { id, type, createdAt, note, masked } = record;
    const item = { id, type, createdAt, note, masked, permanent: true };
    if (type === 'text') {
      if (typeof record.content !== 'string') throw invalid();
      return { item: { ...item, content: record.content } };
    }
    if (typeof record.png !== 'string') throw invalid();
    const png = Buffer.from(record.png, 'base64');
    if (!png.subarray(0, 8).equals(pngSignature) || png.toString('base64') !== record.png || !isPng(png)) throw invalid();
    return { item, png };
  });
}

function saveBackup(destination, backup) {
  const filename = path.resolve(destination);
  const temp = path.join(path.dirname(filename), `.blueclip-backup-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temp, JSON.stringify(backup), { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(temp, filename);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

function backupKey(item, fingerprint) {
  const contentKey = item.type === 'text'
    ? createHash('sha256').update(item.content || '').digest('hex')
    : fingerprint;
  return JSON.stringify([item.type, contentKey, item.note || '', Boolean(item.masked)]);
}

module.exports = { createBackup, parseBackup, saveBackup, backupKey };
