use md5::{Digest, Md5};
use std::fs::File;
use std::io::Read;
use std::path::Path;

pub fn md5_hex(input: &str) -> String {
    md5_hex_bytes(input.as_bytes())
}

/// 二进制内容直接哈希 (文件字节等), 不经 UTF-8 转换。
pub fn md5_hex_bytes(input: &[u8]) -> String {
    let mut hasher = Md5::new();
    hasher.update(input);
    let result = hasher.finalize();
    hex::encode(result)
}

/// 流式计算文件 MD5。
pub fn md5_hex_file(path: &Path) -> std::io::Result<String> {
    let mut hasher = Md5::new();
    let mut file = File::open(path)?;
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hex::encode(hasher.finalize()))
}