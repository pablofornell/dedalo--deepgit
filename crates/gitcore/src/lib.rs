//! gitcore: a blocking Rust library that runs the `git` CLI and parses its output.
//! No Tauri dependency; the app layer wraps these functions in `spawn_blocking`.

pub mod auth;
pub mod clone;
pub mod conflicts;
pub mod diff;
pub mod discover;
pub mod error;
pub mod files;
pub mod graph;
pub mod history;
pub mod identity;
pub mod image;
pub mod init;
pub mod log;
pub mod model;
pub mod ops;
pub mod paths;
pub mod refs;
pub mod runner;
pub mod state;
pub mod status;
pub mod tree;

pub use auth::{AuthBroker, AuthContext, AuthMode, AuthOp, AuthOutcome, AuthTicket};
pub use error::GitError;
pub use identity::{Identity, IdentityScope, IdentityValues};
pub use model::*;
pub use runner::{CancelToken, Git, Output, RawOutput, RecordsOpts, Sink, StderrSink};
