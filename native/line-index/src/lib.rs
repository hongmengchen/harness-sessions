//! Byte offsets only. No filesystem imports, decoding or access to the host.
//! The JS owner copies one block and consumes its result synchronously.
use std::arch::wasm32::*;

const SIZE: usize = 65536;
static mut BLOCK: [u8; SIZE] = [0; SIZE];
static mut OFFSETS: [u16; SIZE] = [0; SIZE];

#[no_mangle]
pub extern "C" fn input_ptr() -> *mut u8 {
    std::ptr::addr_of_mut!(BLOCK).cast()
}

#[no_mangle]
pub extern "C" fn output_ptr() -> *const u16 {
    std::ptr::addr_of!(OFFSETS).cast()
}

#[no_mangle]
pub extern "C" fn scan(len: usize) -> usize {
    if len > SIZE {
        return 0;
    }
    // SAFETY: the host owns a single unshared wasm instance. Blocks are disjoint
    // and no callbacks can re-enter the function. Each byte produces <= 1 offset.
    unsafe {
        let bytes = std::slice::from_raw_parts(input_ptr(), len);
        let out =
            std::slice::from_raw_parts_mut(std::ptr::addr_of_mut!(OFFSETS).cast::<u16>(), SIZE);
        let mut count = 0;
        let mut pos = 0;
        while pos + 16 <= len {
            let chunk = v128_load(bytes.as_ptr().add(pos).cast());
            let mut mask = i8x16_bitmask(i8x16_eq(chunk, i8x16_splat(10)));
            while mask != 0 {
                out[count] = pos as u16 + mask.trailing_zeros() as u16;
                mask &= mask - 1;
                count += 1;
            }
            pos += 16;
        }
        for i in pos..len {
            if bytes[i] == 10 {
                out[count] = i as u16;
                count += 1;
            }
        }
        count
    }
}
