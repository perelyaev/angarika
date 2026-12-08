import { flushPromises, mount } from '@vue/test-utils';
import { createSSRApp, defineComponent, h } from 'vue';
import { renderToString } from '@vue/server-renderer';
import { describe, expect, it } from 'vitest';
import { createAngarikaPlugin, provideAngarika, useAngarika, useQuery } from './index.js';

describe('плагин и provide', () => {
  it('createAngarikaPlugin отдаёт клиента через useAngarika', () => {
    const Child = defineComponent({
      setup() {
        const client = useAngarika<{ readonly name: string }>();
        return () => h('span', client.name);
      },
    });

    const wrapper = mount(Child, {
      global: { plugins: [createAngarikaPlugin({ name: 'api' })] },
    });

    expect(wrapper.text()).toBe('api');
  });

  it('provideAngarika работает в setup без плагина', () => {
    const Child = defineComponent({
      setup() {
        const client = useAngarika<{ readonly name: string }>();
        return () => h('span', client.name);
      },
    });

    const Parent = defineComponent({
      setup() {
        provideAngarika({ name: 'provided' });
        return () => h(Child);
      },
    });

    expect(mount(Parent).text()).toBe('provided');
  });

  it('вне provide — внятная ошибка', () => {
    const Child = defineComponent({
      setup() {
        useAngarika();
        return () => h('div');
      },
    });

    expect(() => mount(Child)).toThrow(/createAngarikaPlugin/u);
  });
});

describe('SSR', () => {
  it('renderToString отдаёт initialData и клиента без эффектов', async () => {
    const app = createSSRApp(
      defineComponent({
        setup() {
          const client = useAngarika<{ readonly name: string }>();
          const query = useQuery(() => Promise.resolve('fetched'), { initialData: 'initial' });

          return () =>
            h('main', [
              h('span', client.name),
              h('span', query.data.value ?? 'none'),
              h('span', String(query.isLoading.value)),
            ]);
        },
      }),
    );

    app.use(createAngarikaPlugin({ name: 'api' }));

    const html = await renderToString(app);

    expect(html).toContain('<span>api</span>');
    expect(html).toContain('<span>initial</span>');
    expect(html).toContain('<span>false</span>');
  });

  it('useQuery не падает в SSR при enabled=false', async () => {
    const app = createSSRApp(
      defineComponent({
        setup() {
          useQuery(() => Promise.resolve('never'), { enabled: false, initialData: 'fallback' });
          return () => h('span', 'ok');
        },
      }),
    );

    expect(await renderToString(app)).toContain('ok');
    await flushPromises();
  });
});
