import { contractVersion } from '../contract.js';
import type { CliManifest } from '../manifest.js';
import { defineCommand, type Command } from '../types.js';
import { DOCS_URL, REPOSITORY_URL } from './help.js';

export function createAboutCommand(manifest: CliManifest): Command {
  return defineCommand({
    name: 'about',
    description: 'Версия CLI, версия контракта и окружение',
    run(context): number {
      if (context.io.json) {
        context.io.outJson({
          name: manifest.name,
          version: manifest.version,
          contractVersion,
          node: {
            version: process.version,
            platform: process.platform,
            arch: process.arch,
          },
          docs: DOCS_URL,
          repository: REPOSITORY_URL,
        });
        return 0;
      }

      context.io.out(`${manifest.name} ${manifest.version}`);
      context.io.out(`contract: ${String(contractVersion)}`);
      context.io.out(`node: ${process.version} (${process.platform} ${process.arch})`);
      context.io.out(`docs: ${DOCS_URL}`);
      context.io.out(`repository: ${REPOSITORY_URL}`);
      return 0;
    },
  });
}
