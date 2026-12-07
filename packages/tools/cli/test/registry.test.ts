import { describe, expect, it } from 'vitest';
import { CommandRegistry, registerCommands } from '../src/registry.js';
import { contractVersion } from '../src/contract.js';
import { defineCommand, defineConfig } from '../src/types.js';
import type { Command } from '../src/types.js';

function command(name: string, extra: Partial<Command> = {}): Command {
  return defineCommand({
    name,
    description: `команда ${name}`,
    run: () => 0,
    ...extra,
  });
}

describe('CommandRegistry', () => {
  it('регистрирует команду и находит её по имени', () => {
    const registry = new CommandRegistry().register(command('about'));

    expect(registry.get('about')?.name).toBe('about');
    expect(registry.get('missing')).toBeUndefined();
  });

  it('резолвит алиасы', () => {
    const registry = new CommandRegistry().register(command('route:list', { aliases: ['routes'] }));

    expect(registry.resolve('routes')?.name).toBe('route:list');
  });

  it('падает на дубликате имени', () => {
    const registry = new CommandRegistry().register(command('doctor'));

    expect(() => registry.register(command('doctor'))).toThrow(/уже зарегистрирована/u);
  });

  it('падает на дубликате флага внутри команды', () => {
    const registry = new CommandRegistry();

    expect(() =>
      registry.register(
        command('make:route', {
          options: [
            { name: 'dir', flags: ['--dir'], type: 'string', description: 'dir' },
            { name: 'other', flags: ['--dir'], type: 'string', description: 'other' },
          ],
        }),
      ),
    ).toThrow(/объявлен дважды/u);
  });

  it('падает на недопустимом имени команды', () => {
    const registry = new CommandRegistry();

    expect(() => registry.register(command('Make Route'))).toThrow(/недопустимое имя/u);
  });

  it('сохраняет порядок регистрации для help', () => {
    const registry = registerCommands(new CommandRegistry(), [
      command('help'),
      command('about'),
      command('doctor'),
    ]);

    expect(registry.list().map((item) => item.name)).toEqual(['help', 'about', 'doctor']);
    expect(registry.names()).toEqual(['help', 'about', 'doctor']);
  });

  it('defineCommand сохраняет объект, contractVersion равен 1', () => {
    const source = command('about');

    expect(defineCommand(source)).toBe(source);
    expect(contractVersion).toBe(1);
  });

  it('defineConfig валидирует app', () => {
    const config = defineConfig({ app: './src/app.ts' });
    expect(config.app).toBe('./src/app.ts');

    expect(() => defineConfig({ app: '   ' })).toThrow(/app/u);
  });
});
