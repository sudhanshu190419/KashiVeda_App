// scratch/test_mp4_parser.js

function buildSyntheticMp4(durationSec, timescale, width, height, videoCodec = 'avc1', audioCodec = 'mp4a') {
  // Construct a minimal valid MP4 buffer containing ftyp, moov -> mvhd, trak (video), trak (audio)
  const duration = Math.round(durationSec * timescale);
  
  // 1. mvhd box: 108 bytes (version 0)
  // size(4) + 'mvhd'(4) + ver/flags(4) + creat(4) + mod(4) + timescale(4) + duration(4) + rate(4) + vol(2) + reserved(10) + matrix(36) + pre_def(24) + next_track_id(4)
  const mvhdSize = 108;
  const mvhd = Buffer.alloc(mvhdSize);
  mvhd.writeUInt32BE(mvhdSize, 0);
  mvhd.write('mvhd', 4);
  mvhd.writeUInt8(0, 8); // version 0
  mvhd.writeUInt32BE(timescale, 20);
  mvhd.writeUInt32BE(duration, 24);

  // 2. Video stsd box
  // entry: size(4) + 'avc1'(4) + reserved(6) + data_ref_idx(2) + pre_def(16) + width(2) + height(2) + res(14) + frame_count(2) + compressorname(32) + depth(2) + pre_def(2)
  const avc1Size = 8 + 6 + 2 + 16 + 2 + 2 + 14 + 2 + 32 + 2 + 2;
  const avc1 = Buffer.alloc(avc1Size);
  avc1.writeUInt32BE(avc1Size, 0);
  avc1.write(videoCodec, 4);
  avc1.writeUInt16BE(width, 24 + 8); // offset to width in visual sample entry
  avc1.writeUInt16BE(height, 26 + 8);

  const videoStsdSize = 16 + avc1Size;
  const videoStsd = Buffer.alloc(videoStsdSize);
  videoStsd.writeUInt32BE(videoStsdSize, 0);
  videoStsd.write('stsd', 4);
  videoStsd.writeUInt32BE(1, 12); // entry count 1
  avc1.copy(videoStsd, 16);

  // video trak hierarchy: stbl -> minf -> mdia -> trak
  const stblSize = 8 + videoStsdSize;
  const stbl = Buffer.alloc(stblSize);
  stbl.writeUInt32BE(stblSize, 0);
  stbl.write('stbl', 4);
  videoStsd.copy(stbl, 8);

  const minfSize = 8 + stblSize;
  const minf = Buffer.alloc(minfSize);
  minf.writeUInt32BE(minfSize, 0);
  minf.write('minf', 4);
  stbl.copy(minf, 8);

  const mdiaSize = 8 + minfSize;
  const mdia = Buffer.alloc(mdiaSize);
  mdia.writeUInt32BE(mdiaSize, 0);
  mdia.write('mdia', 4);
  minf.copy(mdia, 8);

  const videoTrakSize = 8 + mdiaSize;
  const videoTrak = Buffer.alloc(videoTrakSize);
  videoTrak.writeUInt32BE(videoTrakSize, 0);
  videoTrak.write('trak', 4);
  mdia.copy(videoTrak, 8);

  // 3. Audio stsd box
  const mp4aSize = 8 + 6 + 2 + 8 + 2 + 2 + 4 + 4;
  const mp4a = Buffer.alloc(mp4aSize);
  mp4a.writeUInt32BE(mp4aSize, 0);
  mp4a.write(audioCodec, 4);

  const audioStsdSize = 16 + mp4aSize;
  const audioStsd = Buffer.alloc(audioStsdSize);
  audioStsd.writeUInt32BE(audioStsdSize, 0);
  audioStsd.write('stsd', 4);
  audioStsd.writeUInt32BE(1, 12);
  mp4a.copy(audioStsd, 16);

  const audioStblSize = 8 + audioStsdSize;
  const audioStbl = Buffer.alloc(audioStblSize);
  audioStbl.writeUInt32BE(audioStblSize, 0);
  audioStbl.write('stbl', 4);
  audioStsd.copy(audioStbl, 8);

  const audioMinfSize = 8 + audioStblSize;
  const audioMinf = Buffer.alloc(audioMinfSize);
  audioMinf.writeUInt32BE(audioMinfSize, 0);
  audioMinf.write('minf', 4);
  audioStbl.copy(audioMinf, 8);

  const audioMdiaSize = 8 + audioMinfSize;
  const audioMdia = Buffer.alloc(audioMdiaSize);
  audioMdia.writeUInt32BE(audioMdiaSize, 0);
  audioMdia.write('mdia', 4);
  audioMinf.copy(audioMdia, 8);

  const audioTrakSize = 8 + audioMdiaSize;
  const audioTrak = Buffer.alloc(audioTrakSize);
  audioTrak.writeUInt32BE(audioTrakSize, 0);
  audioTrak.write('trak', 4);
  audioMdia.copy(audioTrak, 8);

  // moov box
  const moovSize = 8 + mvhdSize + videoTrakSize + audioTrakSize;
  const moov = Buffer.alloc(moovSize);
  moov.writeUInt32BE(moovSize, 0);
  moov.write('moov', 4);
  let offset = 8;
  mvhd.copy(moov, offset); offset += mvhdSize;
  videoTrak.copy(moov, offset); offset += videoTrakSize;
  audioTrak.copy(moov, offset);

  // ftyp box (32 bytes)
  const ftyp = Buffer.alloc(32);
  ftyp.writeUInt32BE(32, 0);
  ftyp.write('ftyp', 4);
  ftyp.write('isom', 8);

  // mdat box (simulate 10MB of media data before moov)
  const mdatHeader = Buffer.alloc(8);
  const fakeMdatPayloadSize = 10000;
  mdatHeader.writeUInt32BE(8 + fakeMdatPayloadSize, 0);
  mdatHeader.write('mdat', 4);
  const fakeMdat = Buffer.concat([mdatHeader, Buffer.alloc(fakeMdatPayloadSize)]);

  return Buffer.concat([ftyp, fakeMdat, moov]);
}

const synthetic = buildSyntheticMp4(45.5, 1000, 1280, 720, 'avc1', 'mp4a');
console.log('Synthetic MP4 created, length:', synthetic.length);

function parseMp4Metadata(arrayBuffer) {
  const view = new DataView(arrayBuffer);
  const totalLength = arrayBuffer.byteLength;

  let durationSeconds = 0;
  let timescale = 0;
  let width = null;
  let height = null;
  let videoCodec = null;
  let audioCodec = null;

  function readString(offset, length) {
    let str = '';
    for (let i = 0; i < length; i++) {
      str += String.fromCharCode(view.getUint8(offset + i));
    }
    return str;
  }

  function scanAtoms(start, end) {
    let offset = start;
    while (offset + 8 <= end) {
      let size = view.getUint32(offset);
      const type = readString(offset + 4, 4);

      if (size === 0) {
        // Extends to end of file
        size = end - offset;
      } else if (size === 1) {
        // 64-bit size
        if (offset + 16 > end) break;
        const high = view.getUint32(offset + 8);
        const low = view.getUint32(offset + 12);
        size = high * 4294967296 + low;
      }

      if (size < 8 || offset + size > end) {
        // Corrupted or truncated box
        break;
      }

      const contentStart = offset + (size === 1 ? 16 : 8);
      const contentEnd = offset + size;

      if (type === 'moov' || type === 'trak' || type === 'mdia' || type === 'minf' || type === 'stbl') {
        scanAtoms(contentStart, contentEnd);
      } else if (type === 'mvhd') {
        const version = view.getUint8(contentStart);
        if (version === 0) {
          if (contentStart + 20 <= contentEnd) {
            timescale = view.getUint32(contentStart + 12);
            const duration = view.getUint32(contentStart + 16);
            if (timescale > 0) {
              durationSeconds = duration / timescale;
            }
          }
        } else if (version === 1) {
          if (contentStart + 28 <= contentEnd) {
            timescale = view.getUint32(contentStart + 20);
            const high = view.getUint32(contentStart + 24);
            const low = view.getUint32(contentStart + 28);
            const duration = high * 4294967296 + low;
            if (timescale > 0) {
              durationSeconds = duration / timescale;
            }
          }
        }
      } else if (type === 'stsd') {
        // Sample Table Sample Description
        if (contentStart + 8 <= contentEnd) {
          const entryCount = view.getUint32(contentStart + 4);
          let entryOffset = contentStart + 8;
          for (let i = 0; i < entryCount && entryOffset + 8 <= contentEnd; i++) {
            const entrySize = view.getUint32(entryOffset);
            const format = readString(entryOffset + 4, 4);
            
            // Visual formats
            if (['avc1', 'avc3', 'h264', 'hev1', 'hvc1', 'vp09', 'mp4v'].includes(format.toLowerCase())) {
              videoCodec = format;
              if (entryOffset + 34 <= contentEnd) {
                // Visual sample entry: width at offset + 32, height at offset + 34
                width = view.getUint16(entryOffset + 32);
                height = view.getUint16(entryOffset + 34);
              }
            } else if (['mp4a', 'ac-3', 'ec-3', 'opus', 'alac'].includes(format.toLowerCase())) {
              audioCodec = format;
            }
            if (entrySize <= 0) break;
            entryOffset += entrySize;
          }
        }
      }

      offset += size;
    }
  }

  scanAtoms(0, totalLength);

  return {
    durationSeconds: Math.round(durationSeconds * 100) / 100,
    timescale,
    width,
    height,
    videoCodec,
    audioCodec,
    isH264: videoCodec ? ['avc1', 'avc3', 'h264'].includes(videoCodec.toLowerCase()) : false,
    isAac: audioCodec ? ['mp4a'].includes(audioCodec.toLowerCase()) : false,
  };
}

const parsed = parseMp4Metadata(synthetic.buffer.slice(synthetic.byteOffset, synthetic.byteOffset + synthetic.byteLength));
console.log('Parsed metadata:', JSON.stringify(parsed, null, 2));

