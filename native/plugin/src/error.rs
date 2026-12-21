use serde::{Serialize, Serializer};

pub type Result<T> = std::result::Result<T, Error>;

/// Die Texte landen so in der Oberfläche.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Message(String),
    #[error("Bluetooth: {0}")]
    Bluetooth(String),
    #[error("Datei konnte nicht gespeichert werden: {0}")]
    Io(#[from] std::io::Error),
}

impl Error {
    pub fn message(text: impl Into<String>) -> Self {
        Self::Message(text.into())
    }

    pub fn bluetooth(error: impl std::fmt::Display) -> Self {
        Self::Bluetooth(error.to_string())
    }
}

impl Serialize for Error {
    fn serialize<S: Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}
