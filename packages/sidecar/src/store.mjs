import fs from 'node:fs';
import path from 'node:path';

export class AtomicJsonStore {
  constructor(filePath, defaultValue) {
    this.filePath = filePath;
    this.defaultValue = defaultValue;
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    this.data = this._load();
  }

  _load() {
    if (!fs.existsSync(this.filePath)) {
      return structuredClone(this.defaultValue);
    }
    try {
      return JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
    } catch {
      return structuredClone(this.defaultValue);
    }
  }

  save() {
    const tmp = `${this.filePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
  }
}
