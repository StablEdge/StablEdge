use thiserror::Error;

#[derive(Debug, Error)]
pub enum WebResearchError {
    #[error("{0}")]
    Validation(String),
    #[error("{0}")]
    Insecure(String),
    #[error("{0}")]
    Disabled(String),
    #[error("{0}")]
    Network(String),
    #[error("{0}")]
    TooLarge(String),
    #[error("{0}")]
    Parse(String),
    #[error("{0}")]
    Internal(String),
}
