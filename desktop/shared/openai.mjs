// The CLI accepts the symbolic reference only for this provider ID and
// the official Responses endpoint. There is no credential in this object.
export const nativeProvider = 'galama-openai';
export const nativeProviderName = '小狐娘 · OpenAI';
export const personalConfig = model => ({
  access: { type: 'api-key', apiKey: 'env:OPENAI_API_KEY' },
  api: { type: 'openai-responses', baseUrl: 'https://api.openai.com/v1' },
  personalModelIds: [model],
  modelOrder: [model],
});
