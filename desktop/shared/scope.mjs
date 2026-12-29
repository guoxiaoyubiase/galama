import { relativeFile } from './spec.mjs';
const skip =
  /^(node_modules|venv|dist|cache|build|vendor|out|bin|obj|target|__pycache__|coverage|logs|AppData|Windows|Program Files.*|ProgramData|System Volume Information|\$Recycle.Bin)$/i;
export const types =
  /\.(?:txt|md|rst|csv|tsv|log|json|jsonc|xml|toml|yaml|yml|py|c|cc|cpp|h|hpp|java|kt|go|rs|rb|php|cs|vue|ts|tsx|mjs|cjs|jsx?|html|css|scss|less|sql|ps1|sh|bat|cmd|zig|svelte|swift|r|tex)$/i;
export const privateName =
  /^(\.|~|AGENTS\.md$|CLAUDE\.md$|GEMINI\.md$|(?:credentials?|private|apikeys?|secrets?|tokens?|passwords?|auth|cookies?|config\.local|provider_config|sessions?)(\.|$)|.*(?:\.min\.js|\.min\.css|\.map)$)/i;
export const maxFile = 1024 * 1024;
export const canDisplay = file => types.test(file) || /\.(?:xlsx|docx)$/i.test(file);

export function eligible(key) {
  if (
    !key ||
    key.length > 154 ||
    key.includes('\\') ||
    key.split('/').some(name => privateName.test(name) || skip.test(name))
  )
    return false;
  try {
    return relativeFile(key) === key;
  } catch {
    return false;
  }
}
export const remoteProject = root => typeof root === 'string' && root.startsWith('zcode-remote://');
