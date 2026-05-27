'use strict';

const docusaurusUtils = require('@docusaurus/utils');
const fs = require('node:fs');

const originalGenerate = docusaurusUtils.generate;

function toEsmClientModules(content) {
  const modules = [];
  const requirePattern = /require\("([^"]+)"\),?/g;
  let match = requirePattern.exec(content);
  while (match) {
    modules.push(match[1]);
    match = requirePattern.exec(content);
  }

  const imports = modules
    .map((modulePath) => {
      let importPath = modulePath;
      if (!/\.[a-z0-9]+$/i.test(importPath) && fs.existsSync(`${importPath}.js`)) {
        importPath = `${importPath}.js`;
      }
      return `import "${importPath.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}";`;
    })
    .join('\n');

  return `${imports}\n\nexport default [];\n`;
}

Object.defineProperty(docusaurusUtils, 'generate', {
  configurable: true,
  enumerable: true,
  value: function generateWithEsmClientModules(
    generatedFilesDir,
    file,
    content,
    ...rest
  ) {
    if (file === 'client-modules.js' && typeof content === 'string') {
      return originalGenerate.call(
        this,
        generatedFilesDir,
        file,
        toEsmClientModules(content),
        ...rest,
      );
    }
    if (file === 'registry.js' && typeof content === 'string') {
      return originalGenerate.call(
        this,
        generatedFilesDir,
        file,
        content.replace(/require\.resolveWeak\("[^"]+"\)/g, 'null'),
        ...rest,
      );
    }

    return originalGenerate.call(this, generatedFilesDir, file, content, ...rest);
  },
});
