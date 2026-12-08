const env = require('../config/env');

class WhatsappClient {
  async sendPayload(payload) {
    const { apiVersion, phoneNumberId, accessToken } = env.whatsapp;
    if (!phoneNumberId || !accessToken) {
      console.warn(
        '[Grocery WhatsApp] Skipping outbound API call: WA_PHONE_NUMBER_ID or WA_ACCESS_TOKEN not set'
      );
      return { skipped: true, payload };
    }

    const url = `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken.trim()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        ...payload,
      }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const errMsg = data?.error?.message || `Meta Graph API HTTP ${res.status}`;
      console.error('[Grocery WhatsApp] Send failed:', errMsg, data);
      throw new Error(errMsg);
    }
    return data;
  }

  async sendTextMessage({ to, text }) {
    return this.sendPayload({
      to,
      type: 'text',
      text: { preview_url: false, body: String(text).slice(0, 4096) },
    });
  }

  async sendConfirmButtons({
    to,
    bodyText,
    confirmId,
    cancelId,
    confirmTitle = 'Confirm',
    cancelTitle = 'Cancel',
  }) {
    return this.sendPayload({
      to,
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: String(bodyText).slice(0, 1024) },
        action: {
          buttons: [
            { type: 'reply', reply: { id: confirmId, title: confirmTitle.slice(0, 20) } },
            { type: 'reply', reply: { id: cancelId, title: cancelTitle.slice(0, 20) } },
          ],
        },
      },
    });
  }
}

module.exports = new WhatsappClient();
