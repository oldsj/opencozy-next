//! The contract, `api/openapi.yaml`, in Rust. `cargo xtask gen` writes `generated/`; the rest is
//! what the generated code stands on.
pub mod access;
mod generated;
mod limits;
mod request;

pub use generated::operations::{Operation, Request, read};
pub use limits::Invalid;
pub use request::{Found, Parameters, find};

/// The contract's schemas. Whatever is read from JSON is within their limits; a value made in Rust
/// is checked when somebody reads it.
pub mod types {
    pub use crate::generated::types::*;
}

/// What each operation is asked with, by the contract's tags: `ChoresRead`, `ChoresChange` and so on.
pub mod requests {
    pub use crate::generated::operations::*;
}
