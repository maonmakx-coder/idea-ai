import { createApp } from './app.js';
import { config } from './config.js';

const app = createApp();
app.listen(config.port, () => {
  console.log(`IDEA AI server listening on http://localhost:${config.port}`);
  console.log(
    `  AI text: ${config.anthropic.enabled ? 'on' : 'OFF (ANTHROPIC_API_KEY)'} | images/audio: ${config.openai.enabled ? 'on' : 'OFF (OPENAI_API_KEY)'} | payments: ${config.stripe.enabled ? (config.stripe.testMode ? 'TEST mode' : 'LIVE') : 'OFF (STRIPE_SECRET_KEY)'} | ffmpeg: ${config.tools.ffmpeg ? 'on' : 'missing'}`,
  );
});
