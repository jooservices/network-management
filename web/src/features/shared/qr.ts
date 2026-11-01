const VERSION = 9
const SIZE = VERSION * 4 + 17
const DATA_CODEWORDS = 232
const ECC_CODEWORDS_PER_BLOCK = 30
const BLOCK_DATA_LENGTH = DATA_CODEWORDS / 2

type Matrix = Array<Array<boolean | null>>

function multiply(left: number, right: number): number {
  let product = 0
  for (let bit = 7; bit >= 0; bit -= 1) {
    product = (product << 1) ^ ((product >>> 7) * 0x11d)
    product ^= ((right >>> bit) & 1) * left
  }
  return product
}

function generatorPolynomial(degree: number): number[] {
  let polynomial = [1]
  let root = 1
  for (let index = 0; index < degree; index += 1) {
    const next = new Array<number>(polynomial.length + 1).fill(0)
    polynomial.forEach((coefficient, position) => {
      next[position] ^= coefficient
      next[position + 1] ^= multiply(coefficient, root)
    })
    polynomial = next
    root = multiply(root, 2)
  }
  return polynomial
}

function errorCorrection(data: number[], degree: number): number[] {
  const generator = generatorPolynomial(degree)
  const remainder = [...data, ...new Array<number>(degree).fill(0)]
  for (let index = 0; index < data.length; index += 1) {
    const factor = remainder[index] ?? 0
    if (factor !== 0) {
      generator.forEach((coefficient, position) => {
        remainder[index + position] =
          (remainder[index + position] ?? 0) ^ multiply(coefficient, factor)
      })
    }
  }
  return remainder.slice(data.length)
}

function appendBits(target: number[], value: number, count: number): void {
  for (let index = count - 1; index >= 0; index -= 1) {
    target.push((value >>> index) & 1)
  }
}

function codewordsFor(value: string): number[] {
  const bytes = Array.from(new TextEncoder().encode(value))
  if (bytes.length > 230) {
    throw new RangeError('The authenticator URI is too long to encode')
  }

  const bits: number[] = []
  appendBits(bits, 0b0100, 4)
  appendBits(bits, bytes.length, 8)
  bytes.forEach((byte) => appendBits(bits, byte, 8))
  const capacity = DATA_CODEWORDS * 8
  appendBits(bits, 0, Math.min(4, capacity - bits.length))
  while (bits.length % 8 !== 0) {
    bits.push(0)
  }

  const data: number[] = []
  for (let index = 0; index < bits.length; index += 8) {
    data.push(bits.slice(index, index + 8).reduce((number, bit) => (number << 1) | bit, 0))
  }
  let pad = 0
  while (data.length < DATA_CODEWORDS) {
    data.push(pad % 2 === 0 ? 0xec : 0x11)
    pad += 1
  }

  const firstBlock = data.slice(0, BLOCK_DATA_LENGTH)
  const secondBlock = data.slice(BLOCK_DATA_LENGTH)
  const firstEcc = errorCorrection(firstBlock, ECC_CODEWORDS_PER_BLOCK)
  const secondEcc = errorCorrection(secondBlock, ECC_CODEWORDS_PER_BLOCK)
  const interleaved: number[] = []
  for (let index = 0; index < BLOCK_DATA_LENGTH; index += 1) {
    interleaved.push(firstBlock[index] ?? 0, secondBlock[index] ?? 0)
  }
  for (let index = 0; index < ECC_CODEWORDS_PER_BLOCK; index += 1) {
    interleaved.push(firstEcc[index] ?? 0, secondEcc[index] ?? 0)
  }
  return interleaved
}

function bchRemainder(value: number, polynomial: number): number {
  let remainder = value
  const degree = 31 - Math.clz32(polynomial)
  while (remainder !== 0 && 31 - Math.clz32(remainder) >= degree) {
    remainder ^= polynomial << (31 - Math.clz32(remainder) - degree)
  }
  return remainder
}

function drawMatrix(codewords: number[]): Matrix {
  const matrix: Matrix = Array.from({ length: SIZE }, () =>
    new Array<boolean | null>(SIZE).fill(null),
  )
  const set = (x: number, y: number, value: boolean) => {
    if (x >= 0 && x < SIZE && y >= 0 && y < SIZE) {
      matrix[y]![x] = value
    }
  }

  const finder = (centerX: number, centerY: number) => {
    for (let dy = -1; dy <= 7; dy += 1) {
      for (let dx = -1; dx <= 7; dx += 1) {
        const x = centerX + dx
        const y = centerY + dy
        const distance = Math.max(Math.abs(dx - 3), Math.abs(dy - 3))
        set(x, y, dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6 && (distance === 3 || distance <= 1))
      }
    }
  }
  finder(0, 0)
  finder(SIZE - 7, 0)
  finder(0, SIZE - 7)

  for (let index = 8; index < SIZE - 8; index += 1) {
    if (matrix[6]?.[index] === null) {
      set(index, 6, index % 2 === 0)
    }
    if (matrix[index]?.[6] === null) {
      set(6, index, index % 2 === 0)
    }
  }

  const alignmentCenters = [6, 26, 46]
  for (const centerY of alignmentCenters) {
    for (const centerX of alignmentCenters) {
      if (
        (centerX === 6 && centerY === 6) ||
        (centerX === SIZE - 7 && centerY === 6) ||
        (centerX === 6 && centerY === SIZE - 7)
      ) {
        continue
      }
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          set(centerX + dx, centerY + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
        }
      }
    }
  }

  const versionBits = (VERSION << 12) | bchRemainder(VERSION << 12, 0x1f25)
  for (let index = 0; index < 18; index += 1) {
    const bit = ((versionBits >>> index) & 1) !== 0
    const x = SIZE - 11 + (index % 3)
    const y = Math.floor(index / 3)
    set(x, y, bit)
    set(y, x, bit)
  }

  const formatData = 0b01000
  const formatBits = ((formatData << 10) | bchRemainder(formatData << 10, 0x537)) ^ 0x5412
  for (let index = 0; index <= 5; index += 1) {
    set(8, index, ((formatBits >>> index) & 1) !== 0)
  }
  set(8, 7, ((formatBits >>> 6) & 1) !== 0)
  set(8, 8, ((formatBits >>> 7) & 1) !== 0)
  set(7, 8, ((formatBits >>> 8) & 1) !== 0)
  for (let index = 9; index < 15; index += 1) {
    set(14 - index, 8, ((formatBits >>> index) & 1) !== 0)
  }
  for (let index = 0; index < 8; index += 1) {
    set(SIZE - 1 - index, 8, ((formatBits >>> index) & 1) !== 0)
  }
  for (let index = 8; index < 15; index += 1) {
    set(8, SIZE - 15 + index, ((formatBits >>> index) & 1) !== 0)
  }
  set(8, SIZE - 8, true)

  const bits = codewords.flatMap((word) => {
    const result: number[] = []
    appendBits(result, word, 8)
    return result
  })
  let bitIndex = 0
  let upward = true
  for (let right = SIZE - 1; right >= 1; right -= 2) {
    if (right === 6) {
      right -= 1
    }
    for (let offset = 0; offset < SIZE; offset += 1) {
      const y = upward ? SIZE - 1 - offset : offset
      for (let side = 0; side < 2; side += 1) {
        const x = right - side
        if (matrix[y]?.[x] !== null) {
          continue
        }
        const bit = bits[bitIndex] ?? 0
        const masked = (x + y) % 2 === 0 ? bit ^ 1 : bit
        set(x, y, masked !== 0)
        bitIndex += 1
      }
    }
    upward = !upward
  }
  return matrix.map((row) => row.map((cell) => cell ?? false))
}

export function qrMatrix(value: string): boolean[][] {
  return drawMatrix(codewordsFor(value)) as boolean[][]
}
