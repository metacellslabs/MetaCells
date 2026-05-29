const path = require('node:path');
const { createRequire } = require('node:module');

const appRequire = createRequire(path.resolve(__dirname, '../apps/app/package.json'));
const { themes: prismThemes } = appRequire('prism-react-renderer');

const config = {
  title: 'MetaCells Docs',
  tagline: 'Documentation for MetaCells',
  favicon: 'img/metacells-robot-logo.png',
  url: 'http://localhost:3000',
  baseUrl: '/',
  organizationName: 'metacellslabs',
  projectName: 'metacells-docs',
  onBrokenLinks: 'warn',
  markdown: {
    mermaid: true,
    hooks: {
      onBrokenMarkdownLinks: 'warn',
    },
  },
  i18n: {
    defaultLocale: 'en',
    locales: ['en'],
  },
  future: {
    experimental_router: 'hash',
  },
  presets: [
    [
      appRequire.resolve('@docusaurus/preset-classic'),
      {
        docs: {
          path: '../apps/app/docs',
          include: [
            'intro.md',
            'welcome.md',
            'quickstart.md',
            'app-*.md',
            'app-help-reference/*.md',
            'products/*.md',
            'setup/*.md',
            'integrators/*.md',
            'learn/*.md',
            'solutions/*.md',
            'miscellaneous/*.md',
          ],
          routeBasePath: 'docs',
          sidebarPath: './sidebars.cjs',
          showLastUpdateAuthor: false,
          showLastUpdateTime: true,
        },
        blog: false,
        theme: {
          customCss: './src/css/custom.css',
        },
      },
    ],
  ],
  clientModules: [require.resolve('./src/js/global-search.js')],
  themeConfig: {
    image: 'img/metacells-robot-logo.png',
    navbar: {
      title: 'MetaCells Docs',
      logo: {
        alt: 'MetaCells',
        src: 'img/metacells-robot-logo.png',
      },
      items: [
        {
          type: 'docSidebar',
          sidebarId: 'mainSidebar',
          position: 'left',
          label: 'Docs',
        },
        {
          to: '/docs/welcome',
          label: 'Welcome',
          position: 'left',
        },
        {
          to: '/docs/quickstart',
          label: 'Quickstart',
          position: 'left',
        },
        {
          label: 'Products',
          position: 'left',
          items: [
            { label: 'Web App', to: '/docs/products/web-app' },
            { label: 'Mobile App', to: '/docs/products/mobile-app' },
            { label: 'Desktop App', to: '/docs/products/desktop-app' },
            { label: 'Hub', to: '/docs/products/hub' },
            { label: 'Local Search', to: '/docs/products/local-search' },
            { label: 'Links Shortener', to: '/docs/products/links-shortener' },
            { label: 'Image Generation Service', to: '/docs/products/image-generation-service' },
            { label: 'Local Speech Generation Service', to: '/docs/products/local-speech-generation-service' },
            { label: 'LTX Video Generation Service', to: '/docs/products/ltx-video-generation-service' },
          ],
        },
        {
          to: '/docs/solutions/',
          label: 'Solutions',
          position: 'left',
        },
        {
          to: '/docs/integrators/',
          label: 'Integrators',
          position: 'left',
        },
        {
          to: '/docs/learn/',
          label: 'Learn',
          position: 'left',
        },
        {
          to: '/docs/setup/',
          label: 'Setup',
          position: 'left',
        },
        {
          to: '/docs/app-help-reference',
          label: 'Reference',
          position: 'left',
        },
        {
          href: 'https://metacells.dev',
          label: 'Website',
          position: 'right',
        },
        {
          href: 'https://app.metacells.dev',
          label: 'App',
          position: 'right',
        },
        {
          href: 'https://hub.metacells.dev',
          label: 'Hub',
          position: 'right',
        },
      ],
    },
    footer: {
      style: 'dark',
      links: [
        {
          title: 'MetaCells',
          items: [
            { label: 'Website', href: 'https://metacells.dev' },
            { label: 'App', href: 'https://app.metacells.dev' },
            { label: 'Hub', href: 'https://hub.metacells.dev' },
            { label: 'Welcome', to: '/docs/welcome' },
            { label: 'Quickstart', to: '/docs/quickstart' },
            { label: 'User Guide', to: '/docs/app-user-guide' },
          ],
        },
        {
          title: 'Products',
          items: [
            { label: 'Products', to: '/docs/products/' },
            { label: 'Web App', to: '/docs/products/web-app' },
            { label: 'Mobile App', to: '/docs/products/mobile-app' },
            { label: 'Desktop App', to: '/docs/products/desktop-app' },
            { label: 'Hub', to: '/docs/products/hub' },
            { label: 'Local Search', to: '/docs/products/local-search' },
            { label: 'Links Shortener', to: '/docs/products/links-shortener' },
            { label: 'Image Generation Service', to: '/docs/products/image-generation-service' },
            { label: 'Local Speech Generation Service', to: '/docs/products/local-speech-generation-service' },
            { label: 'LTX Video Generation Service', to: '/docs/products/ltx-video-generation-service' },
          ],
        },
        {
          title: 'Learn And Build',
          items: [
            { label: 'Learn', to: '/docs/learn/' },
            { label: 'Setup', to: '/docs/setup/' },
            { label: 'Reference', to: '/docs/app-help-reference' },
            { label: 'Solutions', to: '/docs/solutions/' },
            { label: 'Integrators', to: '/docs/integrators/' },
            { label: 'Miscellaneous', to: '/docs/miscellaneous/' },
          ],
        },
      ],
      copyright: `Copyright ${new Date().getFullYear()} MetaCells.`,
    },
    prism: {
      theme: prismThemes.github,
      darkTheme: prismThemes.dracula,
    },
  },
};

module.exports = config;
