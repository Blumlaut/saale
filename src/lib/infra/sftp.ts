/**
 * Promise wrappers around the SFTP callbacks the remote file access shares.
 *
 * ssh2 answers on callbacks; both the remote file provider and the infra
 * client need the same handful of them as promises.
 */

import type { FileEntryWithStats, SFTPWrapper, Stats } from "ssh2";

/** Stat a remote path. */
export function sftpStat(sftp: SFTPWrapper, path: string): Promise<Stats> {
  return new Promise((resolve, reject) => {
    sftp.stat(path, (err, stats) => {
      if (err) reject(err);
      else resolve(stats);
    });
  });
}

/** Read a remote file into memory. */
export function sftpReadFile(sftp: SFTPWrapper, path: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    sftp.readFile(path, (err, data) => {
      if (err) reject(err);
      else resolve(data);
    });
  });
}

/** List a remote directory, one level deep. */
export function sftpReaddir(sftp: SFTPWrapper, dir: string): Promise<FileEntryWithStats[]> {
  return new Promise((resolve, reject) => {
    sftp.readdir(dir, (err, entries) => {
      if (err) reject(err);
      else resolve(entries);
    });
  });
}

/** Create one remote directory. Missing parents are the caller's problem. */
export function sftpMkdir(sftp: SFTPWrapper, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    sftp.mkdir(path, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

/** Rename a remote path. */
export function sftpRename(sftp: SFTPWrapper, from: string, to: string): Promise<void> {
  return new Promise((resolve, reject) => {
    sftp.rename(from, to, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

/** Remove one remote file. */
export function sftpUnlink(sftp: SFTPWrapper, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    sftp.unlink(path, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

/** Remove one empty remote directory. */
export function sftpRmdir(sftp: SFTPWrapper, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    sftp.rmdir(path, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}
