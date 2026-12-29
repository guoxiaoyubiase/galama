import { ensure, InputError } from '../shared/spec.mjs';
import { nativeProvider, nativeProviderName, personalConfig } from '../shared/openai.mjs';

// Called inside ZCode's own provider transaction. All other configurations
// keep the original ID allocation. A race must not create a suffixed alias.
export function providerId(ids) {
  ensure(!ids.has(nativeProvider), '该模型提供商已存在，请在 ZCode 模型设置中核对。');
  return nativeProvider;
}

export async function registerProvider(settings, models, model, signal) {
  const already = await models.getView();
  ensure(
    !already.providers.some(p => p.providerId === nativeProvider),
    '已添加过小狐娘模型。可在 ZCode 设置中管理它。',
  );
  signal.throwIfAborted();
  const config = personalConfig(model);
  try {
    const created = await settings.createPersonalProvider({
      providerName: nativeProviderName,
      initialConfig: config,
    });
    ensure(created?.providerId === nativeProvider, '没有收到预期的模型登记回执，请在 ZCode 设置中核对。');
    const found = created.view?.providers?.find(p => p.providerId === nativeProvider);
    const entry = found?.models?.find(m => m.modelId === model);
    if (entry && !entry.enabled) await settings.setPersonalModelEnabled(nativeProvider, model, true);
    const provider = (await models.getView()).providers.find(p => p.providerId === nativeProvider);
    ensure(
      provider?.models.some(m => m.modelId === model),
      'ZCode 没有启用该模型。请在模型设置核对。',
    );
    return nativeProvider + '/' + model;
  } catch (error) {
    if (error instanceof InputError || signal.aborted) throw error;
    throw new InputError('未能核实模型配置。请先在 ZCode 设置中查看模型列表。');
  }
}
