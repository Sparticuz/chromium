# Pre-expanded Chromium layer with Python

This example runs Chromium directly from `/opt/browser/chromium` on an Amazon Linux 2023 Lambda runtime. No Node.js, Python packages, or startup extraction are required. The existing Node.js Brotli layer is unchanged.

## Build the layer ZIP

Download the **pack TAR**, not the Node.js layer ZIP, for your function's architecture from the [Chromium releases](https://github.com/Sparticuz/chromium/releases). Use only trusted release packs and verify the asset's SHA-256 digest before unpacking it. The build needs Bash, `brotli`, `tar`, `zip`, and `unzip`.

From the repository root:

```sh
bash tools/build-expanded-layer.sh chromium-v158.0.0-pack.x64.tar chromium-expanded.x64.zip
```

For Graviton, use the `arm64` pack instead. Set the Lambda architecture to `x86_64` for an `x64` pack or `arm64` for an `arm64` pack. The script only builds the ZIP; for ZIPs over the 50 MB direct-upload limit, upload it to an S3 bucket in the function's region and [publish a layer version from S3](https://docs.aws.amazon.com/lambda/latest/api/API_PublishLayerVersion.html). Attach the resulting layer instead of the Brotli layer. S3 does not bypass Lambda's [250 MiB combined unzipped limit](https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html) for the function and all its layers. The script prints how much room is left.

## Run the smoke test

From the repository root, package the handler:

```sh
zip -j python-chromium-smoke.zip examples/python-with-expanded-layer/lambda_function.py
```

Upload that ZIP as the function code, select Python 3.13 (Amazon Linux 2023), and set the handler to `lambda_function.lambda_handler`. Start with 2,048 MB of memory and a 30-second timeout. With the matching layer attached, invoke the function with `{}`. Success returns `{"rendered": "Chromium layer works"}` after Chromium evaluates JavaScript on a self-contained page.

To launch from another language, use `/opt/browser/chromium`, set `FONTCONFIG_PATH` to `/opt/browser/fonts`, and prepend `/opt/browser/al2023/lib` to `LD_LIBRARY_PATH` **for the browser process**. Keep writable browser data in `/tmp`. The smoke test uses `--no-sandbox` for Lambda and only loads fixed, trusted content; it is not a template for rendering untrusted pages.
