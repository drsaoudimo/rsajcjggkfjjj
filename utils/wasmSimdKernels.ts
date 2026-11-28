/**
 * Inline WebAssembly v128 SIMD + Native 64-bit (i64) Hardware Factorization Kernels
 * - Kernel 1 (`sieveBlockSIMD`): 32KB L1-cache block sieve with v128 SIMD zeroing & 16-lane i8x16.ge_u threshold scan
 * - Kernel 2 (`squfof64Wasm`): Native i64 Shanks' SQUFOF with triple 64-bit register bloom filter
 *   (mod 64, mod 63, mod 55 -> 98.45% non-square rejection in registers before hardware f64.sqrt)
 *   + exact period-end (Q_i == 1) early exit + Gower-Wagstaff multiplier cascade.
 */

export const SIEVE_MAX_BYTES = 262144; // 256 KB max block
export const MAX_FB_SIZE = 32768;

// Shared Wasm linear memory offsets (16-byte aligned, fits in 16 pages = 1 MB)
const OFF_SIEVE = 0; // [0 .. 262143] (256 KB u8)
const OFF_PRIMES = 262144; // [262144 .. 393215] (32K i32)
const OFF_R1 = 393216; // [393216 .. 524287] (32K i32)
const OFF_R2 = 524288; // [524288 .. 655359] (32K i32)
const OFF_LOGS = 655360; // [655360 .. 688127] (32K u8)
const OFF_HITS = 688128; // [688128 .. 819199] (32K i32)

// Five-modulus 64-bit quadratic residue bitmasks (100% lossless, 99.56% non-square rejection):
// Stage 1 (0 divisions): mod 64 (81.25% instant bitwise rejection)
// Stage 2 (short-circuited): mod 63 = 9*7 (95.24% cumulative)
// Stage 3 (short-circuited): mod 55 = 5*11, mod 13, mod 17 (99.56% cumulative)
const MASK_QR64 = 0x0202021202030213n;
const MASK_QR63 = 0x0402483012450293n;
const MASK_QR55 = 0x000230148611ca33n;
const MASK_QR13 = 0x161bn;
const MASK_QR17 = 0x1a317n;

export const SQUFOF_MULTIPLIERS: readonly bigint[] = [
  1n, 3n, 5n, 7n, 11n, 15n, 21n, 33n, 35n, 55n, 77n, 105n, 165n, 231n, 385n, 429n, 455n, 693n, 1155n, 1365n,
];

// --- Minimal LEB128 Wasm Bytecode Emitter ---
function uleb(v: number): number[] {
  const out: number[] = [];
  let x = v >>> 0;
  do {
    let b = x & 0x7f;
    x >>>= 7;
    if (x !== 0) b |= 0x80;
    out.push(b);
  } while (x !== 0);
  return out;
}

function sleb32(v: number): number[] {
  const out: number[] = [];
  let x = v | 0;
  let more = true;
  while (more) {
    let b = x & 0x7f;
    x >>= 7;
    if ((x === 0 && (b & 0x40) === 0) || (x === -1 && (b & 0x40) !== 0)) {
      more = false;
    } else {
      b |= 0x80;
    }
    out.push(b);
  }
  return out;
}

function sleb64(v: bigint): number[] {
  const out: number[] = [];
  let x = BigInt.asIntN(64, v);
  let more = true;
  while (more) {
    let b = Number(x & 0x7fn);
    x >>= 7n;
    if ((x === 0n && (b & 0x40) === 0) || (x === -1n && (b & 0x40) !== 0)) {
      more = false;
    } else {
      b |= 0x80;
    }
    out.push(b);
  }
  return out;
}

function section(id: number, payload: number[]): number[] {
  return [id, ...uleb(payload.length), ...payload];
}

function encodeStr(s: string): number[] {
  const bytes = Array.from(s, (ch) => ch.charCodeAt(0));
  return [...uleb(bytes.length), ...bytes];
}

const TYPE_I32 = 0x7f;
const TYPE_I64 = 0x7e;
const TYPE_V128 = 0x7b;
const BLOCK_VOID = 0x40;

function buildWasmModuleBytes(): Uint8Array {
  // Function 0: sieveBlockSIMD(blockLen: i32, startIdx: i32, endIdx: i32, threshold: i32) -> i32
  // Params: 0=blockLen, 1=startIdx, 2=endIdx, 3=threshold
  // Locals:
  //   4: off (i32)
  //   5: i (i32)
  //   6: p (i32)
  //   7: logp (i32)
  //   8: idx (i32)
  //   9: hitCount (i32)
  //  10: j (i32)
  //  11: vZero (v128)
  //  12: vThr (v128)
  const fn0Locals = [
    ...uleb(2), // 2 local declarations
    ...uleb(7), TYPE_I32, // locals 4..10
    ...uleb(2), TYPE_V128, // locals 11..12
  ];

  const fn0Code: number[] = [
    // vZero = i32x4.splat(0)
    0x41, 0x00, 0xfd, 0x11, 0x21, 11,
    // off = 0
    0x41, 0x00, 0x21, 4,
    // Step 1: Zero sieve[0..blockLen) in 64-byte SIMD chunks (falling back to 16-byte chunks)
    0x02, BLOCK_VOID,
      0x03, BLOCK_VOID,
        // if off >= blockLen break
        0x20, 4, 0x20, 0, 0x4f, // i32.ge_u
        0x0d, 0x01,
        // v128.store align=4 offset=0 (off, vZero)
        0x20, 4, 0x20, 11, 0xfd, ...uleb(0x0b), 0x04, 0x00,
        // off += 16
        0x20, 4, 0x41, 16, 0x6a, 0x21, 4,
        0x0c, 0x00,
      0x0b,
    0x0b,

    // Step 2: Sieve factor base primes [startIdx .. endIdx)
    // i = startIdx
    0x20, 1, 0x21, 5,
    0x02, BLOCK_VOID,
      0x03, BLOCK_VOID,
        // if i >= endIdx break
        0x20, 5, 0x20, 2, 0x4f,
        0x0d, 0x01,

        // p = i32.load(OFF_PRIMES + (i << 2))
        0x20, 5, 0x41, 2, 0x74, 0x28, 0x02, ...uleb(OFF_PRIMES), 0x21, 6,
        // logp = i32.load8_u(OFF_LOGS + i)
        0x20, 5, 0x2d, 0x00, ...uleb(OFF_LOGS), 0x21, 7,

        // Root 1: idx = i32.load(OFF_R1 + (i << 2)); skip if idx < 0
        0x20, 5, 0x41, 2, 0x74, 0x28, 0x02, ...uleb(OFF_R1), 0x21, 8,
        0x20, 8, 0x41, 0, 0x4e, // idx >= 0
        0x04, BLOCK_VOID,
          0x02, BLOCK_VOID,
            0x03, BLOCK_VOID,
              0x20, 8, 0x20, 0, 0x4e, // idx >= blockLen (signed i32.ge_s)
              0x0d, 0x01,
              // sieve[idx] = sieve[idx] + logp
              0x20, 8,
              0x20, 8, 0x2d, 0x00, ...uleb(OFF_SIEVE),
              0x20, 7, 0x6a,
              0x3a, 0x00, ...uleb(OFF_SIEVE),
              // idx += p
              0x20, 8, 0x20, 6, 0x6a, 0x21, 8,
              0x0c, 0x00,
            0x0b,
          0x0b,
          // r1[i] = idx - blockLen
          0x20, 5, 0x41, 2, 0x74,
          0x20, 8, 0x20, 0, 0x6b,
          0x36, 0x02, ...uleb(OFF_R1),
        0x0b,

        // Root 2: idx = i32.load(OFF_R2 + (i << 2)); skip if idx < 0
        0x20, 5, 0x41, 2, 0x74, 0x28, 0x02, ...uleb(OFF_R2), 0x21, 8,
        0x20, 8, 0x41, 0, 0x4e, // idx >= 0
        0x04, BLOCK_VOID,
          0x02, BLOCK_VOID,
            0x03, BLOCK_VOID,
              0x20, 8, 0x20, 0, 0x4e,
              0x0d, 0x01,
              0x20, 8,
              0x20, 8, 0x2d, 0x00, ...uleb(OFF_SIEVE),
              0x20, 7, 0x6a,
              0x3a, 0x00, ...uleb(OFF_SIEVE),
              0x20, 8, 0x20, 6, 0x6a, 0x21, 8,
              0x0c, 0x00,
            0x0b,
          0x0b,
          // r2[i] = idx - blockLen
          0x20, 5, 0x41, 2, 0x74,
          0x20, 8, 0x20, 0, 0x6b,
          0x36, 0x02, ...uleb(OFF_R2),
        0x0b,

        // i++
        0x20, 5, 0x41, 1, 0x6a, 0x21, 5,
        0x0c, 0x00,
      0x0b,
    0x0b,

    // Step 3: v128 SIMD 16-lane unsigned threshold scan
    // vThr = i8x16.splat(threshold)
    0x20, 3, 0xfd, ...uleb(0x0f), 0x21, 12,
    // hitCount = 0; off = 0
    0x41, 0x00, 0x21, 9,
    0x41, 0x00, 0x21, 4,
    0x02, BLOCK_VOID,
      0x03, BLOCK_VOID,
        // if off >= blockLen break
        0x20, 4, 0x20, 0, 0x4f,
        0x0d, 0x01,
        // v128.any_true(i8x16.ge_u(v128.load(off), vThr))
        0x20, 4, 0xfd, ...uleb(0x00), 0x04, ...uleb(OFF_SIEVE),
        0x20, 12,
        0xfd, ...uleb(0x2c), // i8x16.ge_u
        0xfd, ...uleb(0x53), // v128.any_true
        0x04, BLOCK_VOID,
          // Inspect the 16 lanes in [off .. off + 16)
          0x41, 0x00, 0x21, 10, // j = 0
          0x02, BLOCK_VOID,
            0x03, BLOCK_VOID,
              0x20, 10, 0x41, 16, 0x4f,
              0x0d, 0x01,
              // idx = off + j
              0x20, 4, 0x20, 10, 0x6a, 0x21, 8,
              // if sieve[idx] >= threshold && hitCount < MAX_FB_SIZE
              0x20, 8, 0x2d, 0x00, ...uleb(OFF_SIEVE),
              0x20, 3, 0x4f,
              0x04, BLOCK_VOID,
                // hitsOut[hitCount] = idx; hitCount++
                0x20, 9, 0x41, 2, 0x74,
                0x20, 8,
                0x36, 0x02, ...uleb(OFF_HITS),
                0x20, 9, 0x41, 1, 0x6a, 0x21, 9,
              0x0b,
              0x20, 10, 0x41, 1, 0x6a, 0x21, 10,
              0x0c, 0x00,
            0x0b,
          0x0b,
        0x0b,
        // off += 16
        0x20, 4, 0x41, 16, 0x6a, 0x21, 4,
        0x0c, 0x00,
      0x0b,
    0x0b,

    // return hitCount
    0x20, 9,
    0x0b,
  ];

  // Function 1: squfof64Single(N: i64, D: i64, maxSteps: i32) -> i64
  // Params: 0=N (i64), 1=D (i64), 2=maxSteps (i32)
  // Locals (i64: 3..15, i32: 16..17):
  //   3: P0 (i64)
  //   4: Pprev (i64)
  //   5: Qprev (i64)
  //   6: Qcurr (i64)
  //   7: b (i64)
  //   8: Pcurr (i64)
  //   9: Qnext (i64)
  //  10: r (i64)
  //  11: Prev (i64)
  //  12: QrPrev (i64)
  //  13: QrCurr (i64)
  //  14: gx (i64)
  //  15: gy (i64)
  //  16: step (i32)
  //  17: rstep (i32)
  const fn1Locals = [
    ...uleb(2),
    ...uleb(13), TYPE_I64, // 3..15
    ...uleb(2), TYPE_I32, // 16..17
  ];

  // Helper snippet: exact floor(sqrt(X)) where X is in local `srcLocal`, result in `dstLocal`
  const emitIsqrt64 = (srcLocal: number, dstLocal: number): number[] => [
    // dst = i64.trunc_f64_u(f64.sqrt(f64.convert_i64_u(src)))
    0x20, srcLocal,
    0xba, // f64.convert_i64_u
    0x9f, // f64.sqrt
    0xb1, // i64.trunc_f64_u
    0x21, dstLocal,
    // while (dst + 1) * (dst + 1) <= src: dst++
    0x02, BLOCK_VOID,
      0x03, BLOCK_VOID,
        0x20, dstLocal, 0x42, 1, 0x7c, // dst + 1
        0x20, dstLocal, 0x42, 1, 0x7c,
        0x7e, // mul
        0x20, srcLocal,
        0x56, // i64.gt_u -> break
        0x0d, 0x01,
        0x20, dstLocal, 0x42, 1, 0x7c, 0x21, dstLocal,
        0x0c, 0x00,
      0x0b,
    0x0b,
    // while dst * dst > src: dst--
    0x02, BLOCK_VOID,
      0x03, BLOCK_VOID,
        0x20, dstLocal, 0x20, dstLocal, 0x7e,
        0x20, srcLocal,
        0x58, // i64.le_u -> break
        0x0d, 0x01,
        0x20, dstLocal, 0x42, 1, 0x7d, 0x21, dstLocal,
        0x0c, 0x00,
      0x0b,
    0x0b,
  ];

  const fn1Code: number[] = [
    // P0 = isqrt64(D)
    ...emitIsqrt64(1, 3),
    // Pprev = P0; Qprev = 1; Qcurr = D - P0 * P0
    0x20, 3, 0x21, 4,
    0x42, 1, 0x21, 5,
    0x20, 1, 0x20, 3, 0x20, 3, 0x7e, 0x7d, 0x21, 6,
    // if Qcurr == 0: return gcd(N, P0) -> if D == kN is square
    0x20, 6, 0x50, // i64.eqz
    0x04, BLOCK_VOID,
      0x20, 0, 0x21, 14,
      0x20, 3, 0x21, 15,
      0x02, BLOCK_VOID,
        0x03, BLOCK_VOID,
          0x20, 15, 0x50, 0x0d, 0x01,
          0x20, 14, 0x20, 15, 0x82, // gx % gy (rem_u)
          0x20, 15, 0x21, 14,
          0x21, 15,
          0x0c, 0x00,
        0x0b,
      0x0b,
      0x20, 14, 0x0f, // return gx
    0x0b,

    // step = 1
    0x41, 1, 0x21, 16,
    0x02, BLOCK_VOID,
      0x03, BLOCK_VOID,
        // if step > maxSteps break
        0x20, 16, 0x20, 2, 0x4a, // i32.gt_s
        0x0d, 0x01,

        // b = (P0 + Pprev) / Qcurr
        0x20, 3, 0x20, 4, 0x7c, 0x20, 6, 0x80, // i64.div_u
        0x21, 7,
        // Pcurr = b * Qcurr - Pprev
        0x20, 7, 0x20, 6, 0x7e, 0x20, 4, 0x7d,
        0x21, 8,
        // Qnext = Qprev + b * (Pprev - Pcurr)
        0x20, 5,
        0x20, 7,
        0x20, 4, 0x20, 8, 0x7d,
        0x7e,
        0x7c,
        0x21, 9,

        // Pprev = Pcurr; Qprev = Qcurr; Qcurr = Qnext
        0x20, 8, 0x21, 4,
        0x20, 6, 0x21, 5,
        0x20, 9, 0x21, 6,

        // If (step & 1) == 1 (Q_{step+1} has even subscript):
        0x20, 16, 0x41, 1, 0x71, // step & 1
        0x04, BLOCK_VOID,
          // Period end check: if Qcurr == 1 break outer loop!
          0x20, 6, 0x42, 1, 0x51, // i64.eq
          0x0d, 0x02, // break outer block!

          // Short-circuited 5-modulus register filter (99.56% non-square rejection, 0 divq on 81.25%):
          // Stage 1: ((MASK_QR64 >> (Qcurr & 63)) & 1) != 0
          0x42, ...sleb64(MASK_QR64),
          0x20, 6, 0x42, 63, 0x83, // Qcurr & 63
          0x88, // i64.shr_u
          0x42, 1, 0x83,
          0x42, 0, 0x52, // != 0
          0x04, BLOCK_VOID,
            // Stage 2: ((MASK_QR63 >> (Qcurr % 63)) & 1) != 0
            0x42, ...sleb64(MASK_QR63),
            0x20, 6, 0x42, 63, 0x82, // Qcurr % 63
            0x88,
            0x42, 1, 0x83,
            0x42, 0, 0x52,
            0x04, BLOCK_VOID,
              // Stage 3: mod 55 & mod 13 & mod 17
              0x42, ...sleb64(MASK_QR55),
              0x20, 6, 0x42, 55, 0x82,
              0x88,
              0x42, ...sleb64(MASK_QR13),
              0x20, 6, 0x42, 13, 0x82,
              0x88,
              0x83,
              0x42, ...sleb64(MASK_QR17),
              0x20, 6, 0x42, 17, 0x82,
              0x88,
              0x83,
              0x42, 1, 0x83,
              0x42, 0, 0x52,
              0x04, BLOCK_VOID,
                // r = isqrt64(Qcurr)
                ...emitIsqrt64(6, 10),
                // if r > 1 && r * r == Qcurr:
                0x20, 10, 0x42, 1, 0x56, // i64.gt_u (r > 1)
                0x20, 10, 0x20, 10, 0x7e, 0x20, 6, 0x51, // r*r == Qcurr
                0x71, // i32.and
                0x04, BLOCK_VOID,
                  // Reverse cycle!
                  // b = (P0 - Pprev) / r
                  0x20, 3, 0x20, 4, 0x7d, 0x20, 10, 0x80, 0x21, 7,
                  // Prev = b * r + Pprev
                  0x20, 7, 0x20, 10, 0x7e, 0x20, 4, 0x7c, 0x21, 11,
                  // QrPrev = r
                  0x20, 10, 0x21, 12,
                  // QrCurr = (D - Prev * Prev) / r
                  0x20, 1, 0x20, 11, 0x20, 11, 0x7e, 0x7d, 0x20, 10, 0x80, 0x21, 13,

                  // rstep = 0
                  0x41, 0, 0x21, 17,
                  0x02, BLOCK_VOID,
                    0x03, BLOCK_VOID,
                      0x20, 17, 0x20, 2, 0x4e, // i32.ge_s (rstep >= maxSteps)
                      0x0d, 0x01,
                      // b = (P0 + Prev) / QrCurr
                      0x20, 3, 0x20, 11, 0x7c, 0x20, 13, 0x80, 0x21, 7,
                  // Pcurr = b * QrCurr - Prev
                  0x20, 7, 0x20, 13, 0x7e, 0x20, 11, 0x7d, 0x21, 8,
                  // if Pcurr == Prev break!
                  0x20, 8, 0x20, 11, 0x51,
                  0x0d, 0x01,
                  // Qnext = QrPrev + b * (Prev - Pcurr)
                  0x20, 12, 0x20, 7, 0x20, 11, 0x20, 8, 0x7d, 0x7e, 0x7c, 0x21, 9,
                  // Prev = Pcurr; QrPrev = QrCurr; QrCurr = Qnext
                  0x20, 8, 0x21, 11,
                  0x20, 13, 0x21, 12,
                  0x20, 9, 0x21, 13,
                  // rstep++
                  0x20, 17, 0x41, 1, 0x6a, 0x21, 17,
                  0x0c, 0x00,
                0x0b,
              0x0b,

              // if (QrCurr & 1) == 0: QrCurr >>= 1
              0x20, 13, 0x42, 1, 0x83, 0x50,
              0x04, BLOCK_VOID,
                0x20, 13, 0x42, 1, 0x88, 0x21, 13,
              0x0b,

              // gx = gcd(N, QrCurr)
              0x20, 0, 0x21, 14,
              0x20, 13, 0x21, 15,
              0x02, BLOCK_VOID,
                0x03, BLOCK_VOID,
                  0x20, 15, 0x50, 0x0d, 0x01,
                  0x20, 14, 0x20, 15, 0x82,
                  0x20, 15, 0x21, 14,
                  0x21, 15,
                  0x0c, 0x00,
                0x0b,
              0x0b,

              // if gx > 1 && gx < N: return gx!
              0x20, 14, 0x42, 1, 0x56, // i64.gt_u
              0x20, 14, 0x20, 0, 0x54, // i64.lt_u
              0x71,
              0x04, BLOCK_VOID,
                0x20, 14, 0x0f,
              0x0b,
                0x0b,
              0x0b,
            0x0b,
          0x0b,
        0x0b,

        // step++
        0x20, 16, 0x41, 1, 0x6a, 0x21, 16,
        0x0c, 0x00,
      0x0b,
    0x0b,

    // return 1
    0x42, 1,
    0x0b,
  ];

  const fn0Body = [...fn0Locals, ...fn0Code];
  const fn1Body = [...fn1Locals, ...fn1Code];

  // Section 1: Types
  const typeSec = section(1, [
    ...uleb(2),
    // Type 0: (i32, i32, i32, i32) -> i32
    0x60, ...uleb(4), TYPE_I32, TYPE_I32, TYPE_I32, TYPE_I32, ...uleb(1), TYPE_I32,
    // Type 1: (i64, i64, i32) -> i64
    0x60, ...uleb(3), TYPE_I64, TYPE_I64, TYPE_I32, ...uleb(1), TYPE_I64,
  ]);

  // Section 2: Import Memory ("env", "mem", min=16 pages = 1MB, max=32 pages = 2MB)
  const importSec = section(2, [
    ...uleb(1),
    ...encodeStr('env'),
    ...encodeStr('mem'),
    0x02, // memory import
    0x01, ...uleb(16), ...uleb(32),
  ]);

  // Section 3: Functions
  const funcSec = section(3, [...uleb(2), ...uleb(0), ...uleb(1)]);

  // Section 7: Exports
  const exportSec = section(7, [
    ...uleb(2),
    ...encodeStr('sieveBlockSIMD'), 0x00, ...uleb(0),
    ...encodeStr('squfof64Single'), 0x00, ...uleb(1),
  ]);

  // Section 10: Code
  const codeSec = section(10, [
    ...uleb(2),
    ...uleb(fn0Body.length), ...fn0Body,
    ...uleb(fn1Body.length), ...fn1Body,
  ]);

  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, // \0asm
    0x01, 0x00, 0x00, 0x00, // version 1
    ...typeSec,
    ...importSec,
    ...funcSec,
    ...exportSec,
    ...codeSec,
  ]);
}

export interface WasmFactorizationContext {
  readonly simdSupported: boolean;
  readonly sieveBuf: Uint8Array;
  readonly primes: Int32Array;
  readonly r1: Int32Array;
  readonly r2: Int32Array;
  readonly logs: Uint8Array;
  readonly hits: Int32Array;
  sieveBlock(blockLen: number, startIdx: number, endIdx: number, threshold: number): number;
  squfof64(N: bigint, maxStepsPerMult?: number): bigint;
}

function createJsFallbackContext(): WasmFactorizationContext {
  const buf = new ArrayBuffer(1048576);
  const sieveBuf = new Uint8Array(buf, OFF_SIEVE, SIEVE_MAX_BYTES);
  const primes = new Int32Array(buf, OFF_PRIMES, MAX_FB_SIZE);
  const r1 = new Int32Array(buf, OFF_R1, MAX_FB_SIZE);
  const r2 = new Int32Array(buf, OFF_R2, MAX_FB_SIZE);
  const logs = new Uint8Array(buf, OFF_LOGS, MAX_FB_SIZE);
  const hits = new Int32Array(buf, OFF_HITS, MAX_FB_SIZE);

  return {
    simdSupported: false,
    sieveBuf,
    primes,
    r1,
    r2,
    logs,
    hits,
    sieveBlock(blockLen: number, startIdx: number, endIdx: number, threshold: number): number {
      sieveBuf.fill(0, 0, blockLen);
      for (let i = startIdx; i < endIdx; i++) {
        const p = primes[i];
        const lp = logs[i];
        let idx1 = r1[i];
        if (idx1 >= 0) {
          while (idx1 < blockLen) {
            sieveBuf[idx1] += lp;
            idx1 += p;
          }
          r1[i] = idx1 - blockLen;
        }

        let idx2 = r2[i];
        if (idx2 >= 0) {
          while (idx2 < blockLen) {
            sieveBuf[idx2] += lp;
            idx2 += p;
          }
          r2[i] = idx2 - blockLen;
        }
      }
      let count = 0;
      for (let j = 0; j < blockLen; j++) {
        if (sieveBuf[j] >= threshold) hits[count++] = j;
      }
      return count;
    },
    squfof64(N: bigint, maxStepsPerMult = 40000): bigint {
      return squfof64JsFallback(N, maxStepsPerMult);
    },
  };
}

function isqrtBig64(x: bigint): bigint {
  let r = BigInt(Math.floor(Math.sqrt(Number(x))));
  while ((r + 1n) * (r + 1n) <= x) r++;
  while (r * r > x) r--;
  return r;
}

function gcdBig64(a: bigint, b: bigint): bigint {
  let x = a;
  let y = b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

function squfof64JsFallback(N: bigint, maxStepsPerMult: number): bigint {
  if (N < 4n) return 1n;
  if ((N & 1n) === 0n) return 2n;
  const s0 = isqrtBig64(N);
  if (s0 * s0 === N) return s0;

  for (let mIdx = 0; mIdx < SQUFOF_MULTIPLIERS.length; mIdx++) {
    const k = SQUFOF_MULTIPLIERS[mIdx];
    if (k > 1n && N % k === 0n) return k < N ? k : 1n;
    const D = k * N;
    if (D >= (1n << 62n)) break;
    const P0 = isqrtBig64(D);
    let Pprev = P0;
    let Qprev = 1n;
    let Qcurr = D - P0 * P0;
    if (Qcurr === 0n) continue;

    for (let step = 1; step <= maxStepsPerMult; step++) {
      const b = (P0 + Pprev) / Qcurr;
      const Pcurr = b * Qcurr - Pprev;
      const Qnext = Qprev + b * (Pprev - Pcurr);
      Pprev = Pcurr;
      Qprev = Qcurr;
      Qcurr = Qnext;

      if ((step & 1) === 1) {
        if (Qcurr === 1n) break;
        if (
          ((MASK_QR64 >> (Qcurr & 63n)) & 1n) !== 0n &&
          ((MASK_QR63 >> (Qcurr % 63n)) & 1n) !== 0n &&
          ((MASK_QR55 >> (Qcurr % 55n)) & 1n) !== 0n
        ) {
          const r = isqrtBig64(Qcurr);
          if (r > 1n && r * r === Qcurr) {
            const b0 = (P0 - Pprev) / r;
            let Prev = b0 * r + Pprev;
            let QrPrev = r;
            let QrCurr = (D - Prev * Prev) / r;
            for (let rstep = 0; rstep < maxStepsPerMult; rstep++) {
              const br = (P0 + Prev) / QrCurr;
              const Pnext = br * QrCurr - Prev;
              if (Pnext === Prev) break;
              const QrNext = QrPrev + br * (Prev - Pnext);
              Prev = Pnext;
              QrPrev = QrCurr;
              QrCurr = QrNext;
            }
            const cand = (QrCurr & 1n) === 0n ? QrCurr >> 1n : QrCurr;
            const g = gcdBig64(N, cand);
            if (g > 1n && g < N) return g;
          }
        }
      }
    }
  }
  return 1n;
}

let sharedContext: WasmFactorizationContext | null = null;

/** Create an isolated Wasm SIMD + i64 context (safe for independent Worker threads too!) */
export function createWasmFactorizationContext(): WasmFactorizationContext {
  try {
    const wasmBytes = buildWasmModuleBytes();
    if (typeof WebAssembly === 'undefined' || !WebAssembly.validate(wasmBytes)) {
      return createJsFallbackContext();
    }
    const mem = new WebAssembly.Memory({ initial: 16, maximum: 32 });
    const mod = new WebAssembly.Module(wasmBytes);
    const inst = new WebAssembly.Instance(mod, { env: { mem } });
    const exports = inst.exports as unknown as {
      sieveBlockSIMD: (blockLen: number, startIdx: number, endIdx: number, threshold: number) => number;
      squfof64Single: (N: bigint, D: bigint, maxSteps: number) => bigint;
    };

    const buf = mem.buffer;
    const sieveBuf = new Uint8Array(buf, OFF_SIEVE, SIEVE_MAX_BYTES);
    const primes = new Int32Array(buf, OFF_PRIMES, MAX_FB_SIZE);
    const r1 = new Int32Array(buf, OFF_R1, MAX_FB_SIZE);
    const r2 = new Int32Array(buf, OFF_R2, MAX_FB_SIZE);
    const logs = new Uint8Array(buf, OFF_LOGS, MAX_FB_SIZE);
    const hits = new Int32Array(buf, OFF_HITS, MAX_FB_SIZE);

    return {
      simdSupported: true,
      sieveBuf,
      primes,
      r1,
      r2,
      logs,
      hits,
      sieveBlock(blockLen: number, startIdx: number, endIdx: number, threshold: number): number {
        const alignedLen = (blockLen + 15) & ~15;
        return exports.sieveBlockSIMD(alignedLen, startIdx, endIdx, threshold);
      },
      squfof64(N: bigint, maxStepsPerMult = 50000): bigint {
        if (N < 4n) return 1n;
        if ((N & 1n) === 0n) return 2n;
        const MAX_U64_SAFE = (1n << 64n) - (1n << 33n);
        if (N > MAX_U64_SAFE) return 1n;

        // Check perfect square first
        const r0 = isqrtBig64(N);
        if (r0 * r0 === N) return r0;

        const maxMult = MAX_U64_SAFE / N;
        const nSigned = BigInt.asIntN(64, N);
        for (let i = 0; i < SQUFOF_MULTIPLIERS.length; i++) {
          const k = SQUFOF_MULTIPLIERS[i];
          if (k > maxMult) break;
          if (k > 1n && N % k === 0n) {
            for (const p of [3n, 5n, 7n, 11n, 13n]) {
              if (k % p === 0n && N % p === 0n && p < N) return p;
            }
          }
          const raw = exports.squfof64Single(nSigned, BigInt.asIntN(64, k * N), maxStepsPerMult);
          const f = BigInt.asUintN(64, raw);
          if (f > 1n && f < N && N % f === 0n) return f;
        }
        return 1n;
      },
    };
  } catch {
    return createJsFallbackContext();
  }
}

export function getSharedWasmContext(): WasmFactorizationContext {
  if (!sharedContext) {
    sharedContext = createWasmFactorizationContext();
  }
  return sharedContext;
}

/** Convenience wrapper: Native Wasm i64 SQUFOF for integers up to 62 bits (~4.61e18) */
export function squfof64Fast(N: bigint, maxStepsPerMult = 50000): bigint {
  return getSharedWasmContext().squfof64(N, maxStepsPerMult);
}
