import { Matrix } from '../types';

export class MatrixMath {
  static transpose(A: Matrix): Matrix {
    const rows = A.length;
    const cols = A[0].length;
    const res: Matrix = new Array(cols);
    for (let j = 0; j < cols; j++) {
      const col = new Array<number>(rows);
      for (let i = 0; i < rows; i++) {
        col[i] = A[i][j];
      }
      res[j] = col;
    }
    return res;
  }

  static multiply(A: Matrix, B: Matrix): Matrix {
    const r1 = A.length;
    const c1 = A[0].length;
    const r2 = B.length;
    const c2 = B[0].length;

    if (c1 !== r2) throw new Error(`Dimension mismatch: ${r1}x${c1} vs ${r2}x${c2}`);

    const res: Matrix = new Array(r1);
    for (let i = 0; i < r1; i++) {
      const rowRes = new Array<number>(c2).fill(0);
      const rowA = A[i];
      for (let k = 0; k < c1; k++) {
        const aik = rowA[k];
        if (aik === 0) continue;
        const rowB = B[k];
        for (let j = 0; j < c2; j++) {
          rowRes[j] += aik * rowB[j];
        }
      }
      res[i] = rowRes;
    }
    return res;
  }

  static add(A: Matrix, B: Matrix): Matrix {
    const rows = A.length;
    const cols = A[0].length;
    if (rows !== B.length || cols !== B[0].length) throw new Error('Dimension mismatch for add');
    const res: Matrix = new Array(rows);
    for (let i = 0; i < rows; i++) {
      const r = new Array<number>(cols);
      const rA = A[i];
      const rB = B[i];
      for (let j = 0; j < cols; j++) r[j] = rA[j] + rB[j];
      res[i] = r;
    }
    return res;
  }

  static subtract(A: Matrix, B: Matrix): Matrix {
    const rows = A.length;
    const cols = A[0].length;
    if (rows !== B.length || cols !== B[0].length) throw new Error('Dimension mismatch for subtract');
    const res: Matrix = new Array(rows);
    for (let i = 0; i < rows; i++) {
      const r = new Array<number>(cols);
      const rA = A[i];
      const rB = B[i];
      for (let j = 0; j < cols; j++) r[j] = rA[j] - rB[j];
      res[i] = r;
    }
    return res;
  }

  static multiplyScalar(A: Matrix, scalar: number): Matrix {
    const rows = A.length;
    const cols = A[0].length;
    const res: Matrix = new Array(rows);
    for (let i = 0; i < rows; i++) {
      const r = new Array<number>(cols);
      const rA = A[i];
      for (let j = 0; j < cols; j++) r[j] = rA[j] * scalar;
      res[i] = r;
    }
    return res;
  }

  static inverse(A: Matrix): Matrix {
    const n = A.length;
    if (n !== A[0].length) throw new Error('Matrix must be square');

    const M = A.map((row, i) => [
      ...row,
      ...Array(n)
        .fill(0)
        .map((_, j) => (i === j ? 1 : 0)),
    ]);

    for (let i = 0; i < n; i++) {
      let pivot = M[i][i];
      let pivotRow = i;
      for (let k = i + 1; k < n; k++) {
        if (Math.abs(M[k][i]) > Math.abs(pivot)) {
          pivot = M[k][i];
          pivotRow = k;
        }
      }

      [M[i], M[pivotRow]] = [M[pivotRow], M[i]];

      if (Math.abs(pivot) < 1e-10) throw new Error('Matrix is singular');
      const invPivot = 1 / pivot;
      for (let j = 0; j < 2 * n; j++) M[i][j] *= invPivot;

      for (let k = 0; k < n; k++) {
        if (k !== i) {
          const factor = M[k][i];
          if (factor !== 0) {
            for (let j = 0; j < 2 * n; j++) {
              M[k][j] -= factor * M[i][j];
            }
          }
        }
      }
    }
    return M.map((row) => row.slice(n));
  }

  static identity(size: number): Matrix {
    const res: Matrix = new Array(size);
    for (let i = 0; i < size; i++) {
      const row = new Array<number>(size).fill(0);
      row[i] = 1;
      res[i] = row;
    }
    return res;
  }

  static createMetricMatrix(M: Matrix, targetSize: number): Matrix {
    const G = this.identity(targetSize);
    const flatM = M.flat();
    for (let i = 0; i < targetSize; i++) {
      G[i][i] = Math.abs(flatM[i % flatM.length]) / 100.0 + 0.1;
    }
    return G;
  }

  static colVector(v: number[]): Matrix {
    return v.map((val) => [val]);
  }

  static flatten(A: Matrix): number[] {
    return A.map((row) => row[0]);
  }

  static dot(v1: number[], v2: number[]): number {
    let sum = 0;
    const len = v1.length;
    for (let i = 0; i < len; i++) sum += v1[i] * v2[i];
    return sum;
  }

  static normSq(v: number[]): number {
    let sum = 0;
    const len = v.length;
    for (let i = 0; i < len; i++) {
      const x = v[i];
      sum += x * x;
    }
    return sum;
  }

  static norm(v: number[]): number {
    return Math.sqrt(this.normSq(v));
  }

  static getColumns(A: Matrix): Matrix {
    const rows = A.length;
    const cols = A[0].length;
    const result: Matrix = new Array(cols);
    for (let j = 0; j < cols; j++) {
      const col = new Array<number>(rows);
      for (let i = 0; i < rows; i++) col[i] = A[i][j];
      result[j] = col;
    }
    return result;
  }

  static gramSchmidt(basis: number[][]): { star: number[][]; mu: number[][]; normSqArr: number[] } {
    const n = basis.length;
    const dim = basis[0]?.length ?? 0;
    const star: number[][] = basis.map((b) => [...b]);
    const mu: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    const normSqArr = new Array<number>(n).fill(0);

    for (let i = 0; i < n; i++) {
      const si = star[i];
      const bi = basis[i];
      for (let j = 0; j < i; j++) {
        const denom = normSqArr[j];
        if (denom > 1e-18) {
          const sj = star[j];
          let d = 0;
          for (let k = 0; k < dim; k++) d += bi[k] * sj[k];
          const m = d / denom;
          mu[i][j] = m;
          for (let k = 0; k < dim; k++) si[k] -= m * sj[k];
        }
      }
      normSqArr[i] = this.normSq(si);
    }
    return { star, mu, normSqArr };
  }

  /**
   * Accelerated LLL Lattice Reduction with O(n) incremental size-reduction updates
   * and partial Gram-Schmidt recomputation from index (k - 1) on Lovasz swaps.
   */
  static lll(basisCols: number[][], delta: number = 0.99): number[][] {
    const n = basisCols.length;
    if (n <= 1) return basisCols.map((col) => [...col]);
    const dim = basisCols[0].length;
    const basis = basisCols.map((col) => [...col]);

    const { star, mu, normSqArr } = this.gramSchmidt(basis);

    const recomputeGSFrom = (startIdx: number) => {
      for (let i = startIdx; i < n; i++) {
        const bi = basis[i];
        const si = star[i];
        for (let d = 0; d < dim; d++) si[d] = bi[d];
        for (let j = 0; j < i; j++) {
          const denom = normSqArr[j];
          if (denom > 1e-18) {
            const sj = star[j];
            let dotVal = 0;
            for (let d = 0; d < dim; d++) dotVal += bi[d] * sj[d];
            const m = dotVal / denom;
            mu[i][j] = m;
            for (let d = 0; d < dim; d++) si[d] -= m * sj[d];
          } else {
            mu[i][j] = 0;
          }
        }
        normSqArr[i] = this.normSq(si);
      }
    };

    let k = 1;
    let loops = 0;
    while (k < n && loops < 2000) {
      loops++;
      // Incremental O(n) size reduction without recomputing star[0..k]!
      for (let j = k - 1; j >= 0; j--) {
        const mukj = mu[k][j];
        if (Math.abs(mukj) > 0.5) {
          const q = Math.round(mukj);
          const bk = basis[k];
          const bj = basis[j];
          for (let d = 0; d < dim; d++) {
            bk[d] -= q * bj[d];
          }
          mu[k][j] -= q;
          for (let l = 0; l < j; l++) {
            mu[k][l] -= q * mu[j][l];
          }
        }
      }

      const muPrev = mu[k][k - 1];
      if (normSqArr[k] >= (delta - muPrev * muPrev) * normSqArr[k - 1]) {
        k++;
      } else {
        const tmp = basis[k];
        basis[k] = basis[k - 1];
        basis[k - 1] = tmp;
        recomputeGSFrom(k - 1);
        k = Math.max(k - 1, 1);
      }
    }
    return basis;
  }

  /**
   * Babai's Nearest Plane Algorithm
   */
  static babaiNearestPlane(basis: number[][], target: number[]): number[] {
    const { star, normSqArr } = this.gramSchmidt(basis);
    const n = basis.length;
    const dim = target.length;
    const b = [...target];
    const coefficients = new Array<number>(n).fill(0);

    for (let i = n - 1; i >= 0; i--) {
      const denom = normSqArr[i];
      const c = denom > 1e-18 ? Math.round(this.dot(b, star[i]) / denom) : 0;
      coefficients[i] = c;
      if (c !== 0) {
        const bi = basis[i];
        for (let d = 0; d < dim; d++) {
          b[d] -= c * bi[d];
        }
      }
    }

    const result = new Array<number>(dim).fill(0);
    for (let i = 0; i < n; i++) {
      const c = coefficients[i];
      if (c === 0) continue;
      const bi = basis[i];
      for (let d = 0; d < dim; d++) {
        result[d] += c * bi[d];
      }
    }
    return result;
  }

  /**
   * Fast In-Place Jacobi Eigenvalue / Singular Value Decomposition (O(n) Givens sweep per pivot)
   */
  static getSingularValues(A: Matrix): number[] {
    const AT = this.transpose(A);
    const D = this.multiply(AT, A);
    const n = D.length;

    const maxIter = 100;
    for (let iter = 0; iter < maxIter; iter++) {
      let maxVal = 0;
      let p = 0;
      let q = 0;
      for (let i = 0; i < n; i++) {
        const row = D[i];
        for (let j = i + 1; j < n; j++) {
          const v = Math.abs(row[j]);
          if (v > maxVal) {
            maxVal = v;
            p = i;
            q = j;
          }
        }
      }
      if (maxVal < 1e-12) break;

      const dpp = D[p][p];
      const dqq = D[q][q];
      const dpq = D[p][q];
      const phi = 0.5 * Math.atan2(2 * dpq, dqq - dpp);
      const c = Math.cos(phi);
      const s = Math.sin(phi);

      for (let k = 0; k < n; k++) {
        if (k !== p && k !== q) {
          const dkp = D[k][p];
          const dkq = D[k][q];
          const newKp = c * dkp - s * dkq;
          const newKq = s * dkp + c * dkq;
          D[k][p] = newKp;
          D[p][k] = newKp;
          D[k][q] = newKq;
          D[q][k] = newKq;
        }
      }
      D[p][p] = c * c * dpp - 2 * s * c * dpq + s * s * dqq;
      D[q][q] = s * s * dpp + 2 * s * c * dpq + c * c * dqq;
      D[p][q] = 0;
      D[q][p] = 0;
    }

    const sv = new Array<number>(n);
    for (let i = 0; i < n; i++) sv[i] = Math.sqrt(Math.max(0, D[i][i]));
    return sv.sort((a, b) => b - a);
  }

  static getConditionNumber(A: Matrix): number {
    const sv = this.getSingularValues(A);
    const max = sv[0];
    const min = sv[sv.length - 1] || 1e-10;
    return max / min;
  }
}
