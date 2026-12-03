# Crop Doctor model, data use and limitations

## Model selection

Farm Voice optionally runs `neghani/plantvillage-mobilenetv2`, pinned to revision `v1.1`. It is MobileNetV2 based on `google/mobilenet_v2_1.0_224`, fine-tuned on the PlantVillage dataset and, for stage 2, Cropped-PlantDoc. It returns 38 PlantVillage labels across 14 crop types. The v1.1 model card says 27 of 38 classes received Cropped-PlantDoc fine-tuning; the remaining 11 remain PlantVillage-only.

The model files are downloaded once by `Install_Crop_AI_Model.bat` from Hugging Face and cached under the current OS user's Farm Voice model cache. The runtime uses the Hugging Face revision, safetensors weights and bundled image processor. It reads `calibration.json` and applies the published PlantDoc validation temperature of 0.8845188130635788. It uses 0.50 as its abstention threshold, following the stage-2 tune-split recommendation. Neither temperature scaling nor a threshold makes this a field-validated diagnostic.

Source: https://huggingface.co/neghani/plantvillage-mobilenetv2
Model card reports the 38-class taxonomy and Apache-2.0 license metadata.

## Published evaluation context

The model card reports 99.17% top-1 on a 5,430-image held-out PlantVillage test set. PlantVillage photographs are controlled and mostly show an isolated leaf on a plain background; the publisher explicitly warns this is an upper bound for field photos. The v1.1 stage-2 materials cite 137/284 (48.2%) in a separate one-shot final evaluation using PlantDoc and real-photo material. The current model card also describes a different, later 25-photo field/web run with 16.0% top-1 on that small set. These are separate runs on different sets and revisions; do not combine them or interpret either as expected local performance. Both are self-reported by the publisher and neither has been independently reproduced by Farm Voice.

Stage 2's published calibration file reports a temperature of 0.8845188130635788 fitted on 302 PlantDoc validation images. Its threshold sweep reports that 0.50 had 71.4% precision among accepted answers with 57.9% coverage on that tuning split. These are dataset-specific evaluation statistics, not expected real-farm results.

## Inference path

- User photo is resized in the browser and sent to `http://127.0.0.1:8766` (the local service).
- Python decodes the image and runs the installed model on the local CPU.
- The model uses the publisher's processor and a single centred-leaf RGB input; the application does not apply an unvalidated multi-view ensemble.
- The calibrated top class and next-ranked classes are formatted using the local field guide.
- The photo is not uploaded to Google, Hugging Face, or an external inference endpoint. The one-time model installer downloads model files only.
- Account weather, soil-moisture and watering history are added as separate context; they do not change model logits or class ranking.

Google Lens is not automatically invoked. Google does not provide this local application with a supported public reverse-image Lens endpoint returning structured plant diagnoses. Users can choose to open Lens manually and upload the image themselves.

## Coverage and limits

Only the 38 model classes are available, spanning 14 crops. A disease or crop outside that label set may be forced toward a known class, so confidence alone cannot prove that the class is correct. A custom crop name is rejected as unsupported rather than assigned a disease. One leaf per image, centred in daylight, is the intended input. Whole-plant, fruit/stem, mixed-infection, root and unseen deficiency conditions are out of scope.

A score under 0.50 returns “Model uncertain.” A score over threshold is a candidate class, not a confirmed diagnosis. The model may still misclassify a leaf above threshold. Compare several leaves and both surfaces; confirm serious or spreading cases with KVK, PAU, an agricultural university or qualified crop specialist before applying crop-protection products.

## Fallback images

The separate tomato reference fallback uses ten synthetic AI-generated illustrations plus ten mirrored comparison views. They are not PlantVillage data and are not used to claim benchmark accuracy. The sample gallery is hidden from the Crop Doctor page.

## Account persistence

The Windows account database resides at `%LOCALAPPDATA%\FarmVoice\farmvoice.sqlite3`, outside the project ZIP. Existing project-local account databases are migrated on first run if detected. Passwords are stored only as salted PBKDF2-HMAC-SHA256 hashes (310,000 iterations), never plaintext JSON. Remembered sessions last up to 14 days by default. Keep a backup of the SQLite file; do not share it.
