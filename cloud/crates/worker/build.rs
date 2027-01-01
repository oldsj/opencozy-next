//! Gives the code the name people see, as `env!("APP_NAME")`, from the file at the root of the repository.
use std::{error::Error, fs};

const FILE: &str = "../../../name.xcconfig";

fn main() -> Result<(), Box<dyn Error>> {
    println!("cargo:rerun-if-changed={FILE}");
    let text = fs::read_to_string(FILE)?;
    let name = text
        .lines()
        .find_map(|line| line.strip_prefix("APP_NAME = "))
        .ok_or("name.xcconfig has no APP_NAME")?;
    println!("cargo:rustc-env=APP_NAME={}", name.trim());
    Ok(())
}
