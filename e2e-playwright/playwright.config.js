const path = require('path');
const { defineConfig } = require('@playwright/test');
const stack = require('./output/stack.json');

module.exports = defineConfig({
  testDir: './tests',
  outputDir: './output/artifacts',
  workers: 1, // the specs share one hospital and build on each other's records
  timeout: 120000,
  expect: { timeout: 15000 },
  reporter: [
    ['list'],
    ['html', { outputFolder: './output/html', open: 'never' }],
    ['json', { outputFile: './output/results.json' }],
    ['junit', { outputFile: './output/junit.xml' }],
  ],
  use: {
    baseURL: stack.baseUrl,
    viewport: { width: 1440, height: 900 },
    actionTimeout: 15000,
    screenshot: 'on',
    trace: 'retain-on-failure',
    video: 'off',
  },
});
