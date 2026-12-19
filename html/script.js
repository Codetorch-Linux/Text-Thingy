const MAX_CHARS = 1500;

function mulberry32(a) {
    return function() {
        var t = a += 0x6D2B79F5;
        t = Math.imul(t ^ t >>> 15, t | 1);
        t ^= t + Math.imul(t ^ t >>> 7, t | 61);
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    }
}

function getCRC8(data) {
    let crc = 0;
    for (let i = 0; i < data.length; i++) {
        crc ^= data[i];
        for (let j = 0; j < 8; j++) {
            crc = (crc & 0x80) ? ((crc << 1) ^ 0x07) & 0xFF : (crc << 1) & 0xFF;
        }
    }
    return crc;
}

async function deriveTables(key, length) {
    const encoder = new TextEncoder();
    const keyData = encoder.encode(key);
    const hashBuffer = await crypto.subtle.digest('SHA-256', keyData);
    const seed = new DataView(hashBuffer).getUint32(0, true);
    const rng = mulberry32(seed);

    let sbox = Array.from({length: 256}, (_, i) => i);
    for (let i = 255; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [sbox[i], sbox[j]] = [sbox[j], sbox[i]];
    }
    
    let invSbox = new Array(256);
    sbox.forEach((val, i) => invSbox[val] = i);

    let shifts = Array.from({length}, () => Math.floor(rng() * 255) + 1);
    
    let order = Array.from({length}, (_, i) => i);
    for (let i = length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
    }

    return { sbox, invSbox, shifts, order };
}

async function processStream(data, streamType) {
    const stream = new (streamType === 'compress' ? CompressionStream : DecompressionStream)('deflate-raw');
    const writer = stream.writable.getWriter();
    writer.write(data);
    writer.close();
    
    const chunks = [];
    const reader = stream.readable.getReader();
    let result;
    while (!(result = await reader.read()).done) {
        chunks.push(result.value);
    }
    
    const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
    const out = new Uint8Array(totalLen);
    let offset = 0;
    for (let c of chunks) {
        out.set(c, offset);
        offset += c.length;
    }
    return out;
}

async function scramble(text, key = "default-nook-key") {
    if (text.length > MAX_CHARS) throw new Error(`Text must be ${MAX_CHARS} characters or fewer.`);
    
    const raw = new TextEncoder().encode(text);
    const checksum = getCRC8(raw);
    const compressed = await processStream(raw, 'compress');

    const useCompression = compressed.length < raw.length;
    const body = useCompression ? compressed : raw;
    
    const packed = new Uint8Array(2 + body.length);
    packed[0] = useCompression ? 0x01 : 0x00;
    packed[1] = checksum;
    packed.set(body, 2);

    const { sbox, shifts, order } = await deriveTables(key, packed.length);
    const mixed = new Uint8Array(packed.length);
    const shuffled = new Uint8Array(packed.length);

    for (let i = 0; i < packed.length; i++) {
        mixed[i] = sbox[(packed[i] + shifts[i]) & 0xFF];
    }
    for (let i = 0; i < packed.length; i++) {
        shuffled[i] = mixed[order[i]];
    }

    const b64 = btoa(String.fromCharCode.apply(null, shuffled));
    return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function unscramble(code, key = "default-nook-key") {
    let b64 = code.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4 !== 0) b64 += '=';
    
    const binaryStr = atob(b64);
    const shuffled = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i++) shuffled[i] = binaryStr.charCodeAt(i);

    const { invSbox, shifts, order } = await deriveTables(key, shuffled.length);
    
    const mixed = new Uint8Array(shuffled.length);
    for (let i = 0; i < shuffled.length; i++) {
        mixed[order[i]] = shuffled[i];
    }

    const packed = new Uint8Array(shuffled.length);
    for (let i = 0; i < shuffled.length; i++) {
        packed[i] = (invSbox[mixed[i]] - shifts[i]) & 0xFF;
    }

    const flag = packed[0];
    const expectedCrc = packed[1];
    const body = packed.slice(2);

    const raw = flag === 0x01 ? await processStream(body, 'decompress') : body;

    if (getCRC8(raw) !== expectedCrc) {
        throw new Error("Invalid code or wrong key (CRC-8 check failed).");
    }

    return new TextDecoder().decode(raw);
}

const textInput = document.getElementById('textInput');
const textOutput = document.getElementById('textOutput');
const keyInput = document.getElementById('keyInput');
const errorMsg = document.getElementById('errorMessage');

document.getElementById('scrambleBtn').addEventListener('click', async () => {
    errorMsg.textContent = ''; 
    try {
        const result = await scramble(textInput.value, keyInput.value);
        textOutput.value = result;
    } catch (err) {
        errorMsg.textContent = err.message;
    }
});

document.getElementById('unscrambleBtn').addEventListener('click', async () => {
    errorMsg.textContent = ''; 
    try {
        const result = await unscramble(textInput.value.trim(), keyInput.value); 
        textOutput.value = result;
    } catch (err) {
        errorMsg.textContent = "Error: " + err.message + " (Wrong key or corrupted code?)";
    }
});