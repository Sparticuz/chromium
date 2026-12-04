## Upload Lambda layer to AWS

This example uses [OSLS](https://github.com/oss-serverless/osls). With Node.js 24 and configured AWS credentials, set `CHROMIUM_LAYER_ARN` to the versioned ARN of your published Chromium layer (`- arn:aws:lambda:us-east-1:************:layer:chromium:*`), then run `npm install`, `npm run deploy`, and `npm test` to invoke the deployed function.

1. Download the layer zip from the latest Github Release
   ![Step 1](docs/step1.png)
2. Create a S3 bucket, or use a pre-existing bucket, upload the zip, and copy the URL
   ![Step 2](docs/step2.png)
3. Create a new layer or use a pre-existing layer. (If using a pre-existing layer, Create a new verion)
   ![Step 3](docs/step3.png)
4. Use the S3 file to load into to AWS Lambda Layers
   ![Step 4](docs/step4.png)
5. Add the layer to your serverless function

```yaml
service: sls-with-preexisting-layer

provider:
  name: aws
  runtime: nodejs24.x
  stage: dev
  region: us-east-1
  timeout: 300

functions:
  chromium-test:
    handler: index.handler
    layers:
      - ${env:CHROMIUM_LAYER_ARN}
```
