/** A matrix file as the commands read it, with what is wrong in it said a line each. */
import { readFile } from 'node:fs/promises';
import { ZodError } from 'zod';
import { parseMatrix, type PermissionMatrix } from '../matrix.ts';

export class MatrixFileError extends Error {}

export async function readMatrix(file: string): Promise<PermissionMatrix> {
  try {
    return parseMatrix(await readFile(file, 'utf8'));
  } catch (error) {
    if (!(error instanceof ZodError)) {
      throw new MatrixFileError(`${file}: ${(error as Error).message}`, { cause: error });
    }
    const lines = error.issues.map(
      ({ path, message }) => `  ${path.join('.') || '(all)'}: ${message}`,
    );
    throw new MatrixFileError(`${file} is not a permission matrix yet:\n${lines.join('\n')}`, {
      cause: error,
    });
  }
}
