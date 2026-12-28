'use strict';
const path = require('node:path');
const {createHash} = require('node:crypto');

module.exports = {
  get app() {
    const dir = process.env.QUEENS_CASINO_APP;
    if (!dir || !path.isAbsolute(dir)) {
      throw Error('请将 QUEENS_CASINO_APP 设为一代安装目录中 resources/app 的绝对路径。');
    }
    return path.normalize(dir);
  },
  get assets() { return path.join(this.app, 'out', 'renderer', 'assets'); },
  bundle: 'index-c58fc775.js',
  bundleHash: 'b7e6a37fa032512eb2643be7b159d4c04bced252e9ed725c53b3474ec612870a',
  engineHash: '72aae4263c62f1320161f60c24377b5de8f56fd9901d392451f2632e2a26fc8f',
  sha256: bytes => createHash('sha256').update(bytes).digest('hex'),
};
