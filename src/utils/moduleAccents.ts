export interface ModuleAccent {
  key: string;
  label: string;
  color: string;
  /** Subtle background tint for icon badges and active/hover surfaces */
  subtleBg: string;
  /** Subtle border tint on hover */
  borderColor: string;
}

/**
 * Centralized module-specific accent palette for NAROKA MIND.
 * Core modules use the exact user-defined hex colors; secondary tools use
 * harmonious muted accents so the overall interface stays calm and cohesive.
 */
export const MODULE_ACCENTS: Record<string, ModuleAccent> = {
  '/': {
    key: 'dashboard',
    label: 'Dashboard',
    color: '#FF8A24',
    subtleBg: 'rgba(255, 138, 36, 0.13)',
    borderColor: 'rgba(255, 138, 36, 0.34)',
  },
  '/upload': {
    key: 'papers',
    label: 'Research Papers',
    color: '#22D3EE',
    subtleBg: 'rgba(34, 211, 238, 0.12)',
    borderColor: 'rgba(34, 211, 238, 0.32)',
  },
  '/analysis': {
    key: 'analysis',
    label: 'AI Analysis',
    color: '#A78BFA',
    subtleBg: 'rgba(167, 139, 250, 0.13)',
    borderColor: 'rgba(167, 139, 250, 0.34)',
  },
  '/evidence-explorer': {
    key: 'evidence-explorer',
    label: 'Evidence Explorer',
    color: '#FF7518',
    subtleBg: 'rgba(255, 117, 24, 0.14)',
    borderColor: 'rgba(255, 117, 24, 0.36)',
  },
  '/chat': {
    key: 'ask',
    label: 'AI Ask',
    color: '#34D399',
    subtleBg: 'rgba(52, 211, 153, 0.12)',
    borderColor: 'rgba(52, 211, 153, 0.32)',
  },
  '/compare': {
    key: 'compare',
    label: 'Paper Comparison',
    color: '#60A5FA',
    subtleBg: 'rgba(96, 165, 250, 0.13)',
    borderColor: 'rgba(96, 165, 250, 0.34)',
  },
  '/gaps': {
    key: 'gaps',
    label: 'Research Gaps',
    color: '#F472B6',
    subtleBg: 'rgba(244, 114, 182, 0.12)',
    borderColor: 'rgba(244, 114, 182, 0.32)',
  },
  '/graph': {
    key: 'graph',
    label: 'Knowledge Graph',
    color: '#C084FC',
    subtleBg: 'rgba(192, 132, 252, 0.13)',
    borderColor: 'rgba(192, 132, 252, 0.34)',
  },
  '/library': {
    key: 'library',
    label: 'Research Library',
    color: '#FBBF24',
    subtleBg: 'rgba(251, 191, 36, 0.12)',
    borderColor: 'rgba(251, 191, 36, 0.32)',
  },
  '/settings': {
    key: 'settings',
    label: 'Settings',
    color: '#CBD5E1',
    subtleBg: 'rgba(203, 213, 225, 0.11)',
    borderColor: 'rgba(203, 213, 225, 0.28)',
  },
  // Secondary workspace tools (harmonious restrained tones)
  '/article-generator': {
    key: 'article-generator',
    label: 'Article Generator',
    color: '#FB923C',
    subtleBg: 'rgba(251, 146, 60, 0.12)',
    borderColor: 'rgba(251, 146, 60, 0.32)',
  },
  '/integrations': {
    key: 'integrations',
    label: 'Discovery & APIs',
    color: '#38BDF8',
    subtleBg: 'rgba(56, 189, 248, 0.12)',
    borderColor: 'rgba(56, 189, 248, 0.30)',
  },
  '/web-search': {
    key: 'web-search',
    label: 'Live Web Search',
    color: '#2DD4BF',
    subtleBg: 'rgba(45, 212, 191, 0.12)',
    borderColor: 'rgba(45, 212, 191, 0.30)',
  },
  '/doc-analyzer': {
    key: 'doc-analyzer',
    label: 'File Analyzer',
    color: '#FDBA74',
    subtleBg: 'rgba(253, 186, 116, 0.12)',
    borderColor: 'rgba(253, 186, 116, 0.30)',
  },
  '/audio-lab': {
    key: 'audio-lab',
    label: 'Audio Transcribe',
    color: '#E879F9',
    subtleBg: 'rgba(232, 121, 249, 0.11)',
    borderColor: 'rgba(232, 121, 249, 0.28)',
  },
  '/smart-search': {
    key: 'smart-search',
    label: 'Smart Match',
    color: '#FACC15',
    subtleBg: 'rgba(250, 204, 21, 0.11)',
    borderColor: 'rgba(250, 204, 21, 0.28)',
  },
  '/workspace': {
    key: 'workspace',
    label: 'Research Studio',
    color: '#FF7518',
    subtleBg: 'rgba(255, 117, 24, 0.14)',
    borderColor: 'rgba(255, 117, 24, 0.36)',
  },
  '/paper-studio': {
    key: 'paper-studio',
    label: 'Research Paper Studio',
    color: '#FF7518',
    subtleBg: 'rgba(255, 117, 24, 0.14)',
    borderColor: 'rgba(255, 117, 24, 0.36)',
  },
  '/agents': {
    key: 'agents',
    label: 'Agent Intelligence',
    color: '#FF8A24',
    subtleBg: 'rgba(255, 138, 36, 0.14)',
    borderColor: 'rgba(255, 138, 36, 0.36)',
  },
  '/multidisciplinary': {
    key: 'multidisciplinary',
    label: 'Multidisciplinary Hub',
    color: '#FFAA33',
    subtleBg: 'rgba(255, 170, 51, 0.13)',
    borderColor: 'rgba(255, 170, 51, 0.35)',
  },
  '/ml-intelligence': {
    key: 'ml-intelligence',
    label: 'DL & ML Intelligence',
    color: '#FF7518',
    subtleBg: 'rgba(255, 117, 24, 0.14)',
    borderColor: 'rgba(255, 117, 24, 0.36)',
  },
  '/3d-lab': {
    key: '3d-lab',
    label: '3D Observatory',
    color: '#FFAA33',
    subtleBg: 'rgba(255, 170, 51, 0.12)',
    borderColor: 'rgba(255, 170, 51, 0.32)',
  },
  '/evolution': {
    key: 'evolution',
    label: 'Research Evolution',
    color: '#FF9F43',
    subtleBg: 'rgba(255, 159, 67, 0.12)',
    borderColor: 'rgba(255, 159, 67, 0.30)',
  },
  '/understandx': {
    key: 'understandx',
    label: 'UnderstandX AI',
    color: '#67E8F9',
    subtleBg: 'rgba(103, 232, 249, 0.12)',
    borderColor: 'rgba(103, 232, 249, 0.30)',
  },
  '/learning': {
    key: 'learning',
    label: 'Learning Mode',
    color: '#86EFAC',
    subtleBg: 'rgba(134, 239, 172, 0.11)',
    borderColor: 'rgba(134, 239, 172, 0.28)',
  },
  '/help': {
    key: 'help',
    label: 'Help & Support',
    color: '#CBD5E1',
    subtleBg: 'rgba(203, 213, 225, 0.10)',
    borderColor: 'rgba(203, 213, 225, 0.26)',
  },
  '/performance': {
    key: 'performance',
    label: 'Performance',
    color: '#FF8A24',
    subtleBg: 'rgba(255, 138, 36, 0.12)',
    borderColor: 'rgba(255, 138, 36, 0.30)',
  },
};

export function getModuleAccent(path: string): ModuleAccent {
  if (MODULE_ACCENTS[path]) return MODULE_ACCENTS[path];
  const base = '/' + path.split('?')[0].split('/')[1];
  return MODULE_ACCENTS[base] ?? MODULE_ACCENTS['/'];
}
