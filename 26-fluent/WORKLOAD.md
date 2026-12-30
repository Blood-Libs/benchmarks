# 26-fluent Benchmark Workload (Mozilla Project Fluent FTL 1.0)

## Libraries Compared
- **Blood:** `fluent` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `FluentResource.try_new`, `FluentBundle.new("en-US")`, `add_resource`, `format_message`, `format_attribute`.
- **Rust:** `fluent-bundle` `0.16.0` + `unic-langid` `0.9` — `FluentResource::try_new`, `FluentBundle::new`, `add_resource`, `get_message`, `format_pattern`.

## Fixture (`fixture.bin`)
Two `\0`-separated UTF-8 sections:
1. ~11 KiB FTL 1.0 localization resource with 85 messages, parameterized terms (`-product-tier(tier: $tier)`), attributes (`.tooltip`, `.badge`, `.hint`, `.title`), multiline dedented patterns, CLDR plural selectors (`[0]`, `[one]`, `*[other]`), and message-to-message references.
2. 240 formatting calls (`msg_id|attr|name|count|tier|os`) with `use_isolating = false`.

## Parity Checksum (FNV-1a 64-bit)
Parses the FTL resource, loads it into an `en-US` `FluentBundle` (`use_isolating = false`), resolves all 240 messages/attributes with typed `FluentArgs` (`name`, `count`, `tier`, `os`), verifies zero resolver errors, and folds every formatted UTF-8 string into FNV-1a (`0x0100_0000_01b3`).
