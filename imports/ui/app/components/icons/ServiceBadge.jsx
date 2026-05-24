const SERVICE_STYLE_MAP = {
  provider: {
    openai: { glyph: 'OA', logo: '/media/logos/openai.svg', bg: '#ffffff', fg: '#111827' },
    gemini: { glyph: 'G', logo: '/media/logos/google.svg', bg: '#ffffff', fg: '#2857c5' },
    grok: { glyph: 'GX', logo: '/media/logos/grok.webp', bg: '#ffffff', fg: '#1f2937' },
    'aws-bedrock': { glyph: 'AWS', logo: '/media/logos/aws.svg', bg: '#ffffff', fg: '#b15a00' },
    'google-vertex-ai': { glyph: 'VA', logo: '/media/logos/google.svg', bg: '#ffffff', fg: '#1f65b8' },
    'corporate-ai-model': { glyph: 'AI', bg: '#eef1f7', fg: '#425372' },
    deepseek: { glyph: 'DS', bg: '#eef2ff', fg: '#4a3ec7' },
    nvidia: { glyph: 'NV', logo: '/media/logos/nvidia_logo_icon_169902.webp', bg: '#ffffff', fg: '#3f7d20' },
    'lm-studio': { glyph: 'LM', logo: '/media/logos/lm.png', bg: '#ffffff', fg: '#6941c6' },
    ollama: { glyph: 'OL', logo: '/media/logos/Ollama-logo.png', logoShape: 'circle', bg: '#ffffff', fg: '#44525a' },
    'image-generator': { glyph: 'IMG', bg: '#eef7ff', fg: '#28679d' },
    'ltx-video': { glyph: 'VID', logo: '/media/logos/ltx-video.png', bg: '#ffffff', fg: '#b83280' },
    'ltx-video-generator': { glyph: 'VID', logo: '/media/logos/ltx-video.png', bg: '#ffffff', fg: '#b83280' },
  },
  channel: {
    gmail: { glyph: 'GM', bg: '#fde9e7', fg: '#b73d2a' },
    'imap-email': { glyph: 'IM', bg: '#eef5f2', fg: '#2a6a55' },
    telegram: { glyph: 'TG', bg: '#e8f4ff', fg: '#1765ad' },
    twitter: { glyph: 'X', bg: '#eef2f5', fg: '#1f2937' },
    linkedin: { glyph: 'IN', logo: '/media/logos/linkedin.png', bg: '#ffffff', fg: '#0b5cab' },
    reddit: { glyph: 'RD', bg: '#fff1e7', fg: '#c25100' },
    github: { glyph: 'GH', bg: '#f1f2f4', fg: '#1f2937' },
    facebook: { glyph: 'FB', logo: '/media/logos/facebook.png', logoShape: 'circle', bg: '#ffffff', fg: '#315fc7' },
    tiktok: { glyph: 'TT', logo: '/media/logos/tiktok-icon-free-png.webp', bg: '#ffffff', fg: '#111827' },
    instagram: { glyph: 'IG', logo: '/media/logos/instagram.jpg', logoShape: 'circle', bg: '#ffffff', fg: '#c13584' },
    'google-drive': { glyph: 'GD', logo: '/media/logos/google-drive.png', bg: '#ffffff', fg: '#2b7a38' },
    shell: { glyph: 'SH', bg: '#eef1f4', fg: '#374151' },
    'claude-code': { glyph: 'CC', bg: '#fff2e8', fg: '#b6531b' },
    deepseek: { glyph: 'DS', bg: '#eef2ff', fg: '#4a3ec7' },
    sharepoint: { glyph: 'SP', bg: '#e7f6f4', fg: '#0f766e' },
    onedrive: { glyph: 'OD', bg: '#eaf3ff', fg: '#1d5fd0' },
    'sas-institute': { glyph: 'SAS', bg: '#eef2ff', fg: '#434cc9' },
  },
};

function resolveServiceStyle(kind, id, name) {
  const bucket =
    SERVICE_STYLE_MAP[String(kind || '').trim().toLowerCase()] || {};
  const explicit = bucket[String(id || '').trim()] || null;
  if (explicit) return explicit;

  const fallbackGlyph =
    String(name || '')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part.charAt(0).toUpperCase())
      .join('') || '?';

  return {
    glyph: fallbackGlyph,
    logo: '',
    bg: '#eef2f7',
    fg: '#526072',
  };
}

export function ServiceBadge({
  kind = 'provider',
  id = '',
  name = '',
  size = 'md',
  className = '',
}) {
  const style = resolveServiceStyle(kind, id, name);
  const classes = [
    'service-badge',
    `service-badge-${size}`,
    style.logo ? 'service-badge-has-logo' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <span
      className={classes}
      aria-hidden="true"
      style={{
        '--service-badge-bg': style.bg,
        '--service-badge-fg': style.fg,
      }}
    >
      {style.logo ? (
        <img
          className={[
            'service-badge-logo',
            style.logoShape ? `service-badge-logo-${style.logoShape}` : '',
          ]
            .filter(Boolean)
            .join(' ')}
          src={style.logo}
          alt=""
          loading="lazy"
        />
      ) : (
        <span className="service-badge-glyph">{style.glyph}</span>
      )}
    </span>
  );
}
