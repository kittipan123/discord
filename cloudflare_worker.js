// ═══════════════════════════════════════════════════════════════
// Cloudflare Worker — รับ Interaction จาก Discord แล้วส่งต่อไป GAS
// Deploy ที่: https://dash.cloudflare.com → Workers & Pages → Create Worker
// ═══════════════════════════════════════════════════════════════

// ── ตั้งค่าใน Workers → Settings → Variables ──────────────────
// DISCORD_PUBLIC_KEY  = Public Key จาก Discord Developer Portal
// GAS_WEBHOOK_URL     = GAS Web App URL ที่ Deploy แล้ว
// DISCORD_BOT_TOKEN   = Bot Token
// ──────────────────────────────────────────────────────────────

export default {
  async fetch(request, env) {
    if (request.method !== 'POST') {
      return new Response('Method Not Allowed', { status: 405 });
    }

    // ── 1. Verify Discord Signature (บังคับ) ──────────────────
    const signature = request.headers.get('X-Signature-Ed25519');
    const timestamp = request.headers.get('X-Signature-Timestamp');
    const body      = await request.text();

    const isValid = await verifyDiscordSignature(
      env.DISCORD_PUBLIC_KEY, signature, timestamp, body
    );
    if (!isValid) {
      return new Response('Invalid signature', { status: 401 });
    }

    const interaction = JSON.parse(body);

    // ── 2. ตอบ PING (Discord ส่งมาตรวจสอบตอน set Endpoint) ───
    if (interaction.type === 1) {
      return jsonResponse({ type: 1 });
    }

    // ── 3. รับ Button Click (type 3 = MESSAGE_COMPONENT) ──────
    if (interaction.type === 3) {
      const customId  = interaction.data.custom_id; // "ack::ID-xxx" หรือ "accept::ID-xxx"
      const userName  = interaction.member?.nick
                     || interaction.member?.user?.username
                     || interaction.user?.username
                     || 'ไม่ทราบชื่อ';
      const userId    = interaction.member?.user?.id || interaction.user?.id;

      const [action, recordId] = customId.split('::');

      if (action === 'ack') {
        // ── รับทราบ (จากห้องกลุ่ม) ────────────────────────────
        // ส่งข้อมูลไป GAS อัปเดต Sheet
        await forwardToGAS(env.GAS_WEBHOOK_URL, { action: 'acknowledge', recordId, userName });

        // อัปเดตข้อความใน Discord ว่าใครรับทราบแล้ว
        const originalEmbed = interaction.message.embeds?.[0] || {};
        const updatedFields = [...(originalEmbed.fields || [])];

        // หาหรือเพิ่ม field "✅ รับทราบโดย"
        const ackIdx = updatedFields.findIndex(f => f.name === '✅ รับทราบโดย');
        if (ackIdx >= 0) {
          const existing = updatedFields[ackIdx].value;
          if (!existing.includes(userName)) {
            updatedFields[ackIdx].value = existing + ', ' + userName;
          }
        } else {
          updatedFields.push({ name: '✅ รับทราบโดย', value: userName, inline: false });
        }

        return jsonResponse({
          type: 7, // UPDATE_MESSAGE
          data: {
            embeds: [{ ...originalEmbed, fields: updatedFields, color: 0x059669 }],
            components: [{
              type: 1,
              components: [{
                type: 2, style: 2, // GREY (disabled look)
                label: `✅ รับทราบแล้ว (${userName})`,
                custom_id: `done::${recordId}`,
                disabled: false
              }]
            }]
          }
        });

      } else if (action === 'accept') {
        // ── รับงานแล้ว (จาก DM) ───────────────────────────────
        await forwardToGAS(env.GAS_WEBHOOK_URL, { action: 'accept', recordId, userName });

        const originalEmbed = interaction.message.embeds?.[0] || {};

        return jsonResponse({
          type: 7,
          data: {
            embeds: [{
              ...originalEmbed,
              color: 0x059669,
              fields: [
                ...(originalEmbed.fields || []),
                { name: '📋 รับงานโดย', value: `${userName} เวลา ${thaiTime()}`, inline: false }
              ]
            }],
            components: [{
              type: 1,
              components: [{
                type: 2, style: 2,
                label: `✅ รับงานแล้ว`,
                custom_id: `done::${recordId}`,
                disabled: true
              }]
            }]
          }
        });

      } else if (action === 'done') {
        // ปุ่มที่กดแล้ว — ตอบ ephemeral ว่ากดไปแล้ว
        return jsonResponse({
          type: 4,
          data: {
            content: '✅ ดำเนินการแล้ว',
            flags: 64 // EPHEMERAL
          }
        });
      }
    }

    return new Response('Unhandled interaction type', { status: 400 });
  }
};

// ── Helpers ───────────────────────────────────────────────────

async function verifyDiscordSignature(publicKey, signature, timestamp, body) {
  try {
    const key = await crypto.subtle.importKey(
      'raw',
      hexToUint8Array(publicKey),
      { name: 'NODE-ED25519', namedCurve: 'NODE-ED25519' },
      false,
      ['verify']
    );
    const encoder = new TextEncoder();
    return await crypto.subtle.verify(
      'NODE-ED25519',
      key,
      hexToUint8Array(signature),
      encoder.encode(timestamp + body)
    );
  } catch {
    return false;
  }
}

function hexToUint8Array(hex) {
  return new Uint8Array(hex.match(/.{1,2}/g).map(b => parseInt(b, 16)));
}

async function forwardToGAS(gasUrl, payload) {
  try {
    await fetch(gasUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  } catch(e) {
    console.error('GAS forward error:', e);
  }
}

function thaiTime() {
  return new Date().toLocaleString('th-TH', {
    timeZone: 'Asia/Bangkok',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit'
  });
}

function jsonResponse(data) {
  return new Response(JSON.stringify(data), {
    headers: { 'Content-Type': 'application/json' }
  });
}
