# Farm Voice — Crop Doctor & Local Plant Screening Release

This package builds on the existing Farm Voice multi-account dashboard. It retains the Crop Doctor dark frosted-glass page, separate Farm Assistant, weather planner, farm records, local ESP32 bridge and standalone irrigation firmware.

## Plant screening model

Crop Doctor can use `neghani/plantvillage-mobilenetv2` **revision `v1.1`**, a MobileNetV2 image classifier fine-tuned on PlantVillage and Cropped-PlantDoc. The published taxonomy contains 38 classes across 14 crop types. Stage 2 (`v1.1`) adds Cropped-PlantDoc examples for 27 of the 38 classes; the other 11 classes remain represented by PlantVillage-only images. The installed runtime applies the publisher's PlantDoc validation temperature (`0.8845188130635788`) from the required `calibration.json` artifact, and uses the stage-2 confidence threshold of 0.50.

The weights are **not embedded in the ZIP**. Run `Install_Crop_AI_Model.bat` once on a Windows PC with internet access. It creates a CPU-only virtual environment, installs PyTorch/Transformers and downloads only the pinned model/config/processor/calibration files to `%LOCALAPPDATA%\FarmVoice\model-cache`. The normal `start_windows.bat` stays lightweight and does not install the ML runtime. If the optional model cannot load, the dashboard still opens and the bundled tomato-only visual-reference fallback remains available.

Model card and license: https://huggingface.co/neghani/plantvillage-mobilenetv2 (Apache-2.0 metadata). Model revision: `v1.1`. See `MODEL_AND_PRIVACY.md` for detailed methodology, external evaluations and limitations.

### Accuracy expectations

The publisher reports 99.17% top-1 on a held-out PlantVillage test split of 5,430 images, but those are mostly controlled, isolated-leaf photographs; the model card also warns that same-leaf duplicates can inflate this result. Its v1.1 stage-2 materials cite 137/284 (48.2%) in a separate one-shot final mixed PlantDoc/real-photo evaluation. The current model card also describes a different, later 25-photo field/web run at 16.0% top-1. These are separate runs and must not be combined. Farm Voice has not independently reproduced either result; neither is a guarantee for your camera or farm. The score returned by the model is temperature-scaled using the publisher's PlantDoc validation artifact when installed; it is still not a calibrated probability of a confirmed pathogen in your field.

A score below 0.50 returns **Model uncertain**. The threshold and temperature are publisher-fitted on a PlantDoc validation/tuning split; they are not proof of correct field identification. A crop mismatch or a user-entered unsupported crop does not receive a disease diagnosis. The model still forces unknown diseases and crops toward its nearest known class; the confidence gate cannot eliminate that failure mode. Use one leaf, centred in daylight, in focus, with minimal background; retake poor photographs. Confirm important or spreading problems with KVK/PAU/agricultural experts.

## Assessment workflow

1. Choose a crop from the selector or choose Auto-detect. You may type another crop name, but a crop outside the 14 model crops is returned as unsupported.
2. Capture with the browser camera or upload a JPG, PNG or WEBP photo (up to 10 MB).
3. Optionally select visible symptoms and write field notes. These are shown as context; they do not silently alter the model ranking.
4. The browser resizes the photo and submits it to the local service at `127.0.0.1`.
5. The service synchronizes the latest signed-in account data, runs the locally installed model, builds the disease/healthy class explanation and saves the report.
6. The report shows the predicted crop/class, screening score, precautions, prevention and available weather/soil/irrigation context. A healthy class is described as a healthy appearance match, not a guarantee of a disease-free plant.

The staged progress UI corresponds to actual work: image preparation, account-context synchronization, local model screening and report assembly. The image is not uploaded to Google, Hugging Face or a third-party inference API. Google Lens is available only as a manual external second opinion; users must upload the photograph themselves on Google's website.

## Bundled tomato fallback references

`frontend/assets/crop-references/` contains ten synthetic tomato-leaf illustrations and ten mirrored views (20 files), a manifest and a disease guide. These synthetic images support offline fallback and fixture testing only. They are not PlantVillage photographs and do not measure detection accuracy. The fallback is used only for explicitly selected Tomato. It is not presented as the primary classifier when MobileNetV2 is installed.

## Farm Assistant

The separate Farm Assistant includes 50 offline guidance topics spanning leaf diseases, pests, root/wilt problems, nutrient symptoms, seedlings, soil health, salinity, irrigation, sensor calibration, ESP32 pump thresholds and safe crop-protection practice. It uses local phrase/topic matching and available farm sensor context; it is not a live generative AI model. Questions outside its guide receive an explicit no-match response.

## Account persistence and passwords

Farm Voice stores accounts and farm data in SQLite at `%LOCALAPPDATA%\FarmVoice\farmvoice.sqlite3` on Windows. This directory is outside the extracted ZIP, so accounts survive re-extracting/upgrading the project. The service migrates an old project-local `data/farmvoice.sqlite3` on first launch when that legacy file exists. Back up the LocalAppData database to preserve accounts and records.

Passwords are stored as salted PBKDF2-HMAC-SHA256 hashes (310,000 iterations), **never as plaintext in a JSON file**. The “Keep me signed in” checkbox defaults on and saves a persistent session cookie for up to 14 days. After expiry, sign in again with the existing account; do not create a new account. Clearing browser cookies or using another browser also requires sign-in.

## Windows install

1. Extract this ZIP to a normal writable folder.
2. Install Python 3.10 or newer and enable the Python launcher/PATH option.
3. For 38-class, multi-crop screening, double-click `Install_Crop_AI_Model.bat` once while internet is available. This downloads the pinned weights and dependencies; leaf photographs remain local.
4. Double-click `start_windows.bat` and open `http://127.0.0.1:8766`.
5. Sign in with your existing farm account. If this is your first run, create the account once; it is stored outside the extracted project folder.
6. The first model assessment can take longer while the CPU model initializes; subsequent assessments reuse it.

If you only want the tomato fallback, step 5 can be skipped. Camera permission requires the browser to allow camera access; upload remains available if permission is denied.

## ESP32 firmware retained

The existing `firmware/FarmVoice_ESP32_Controller.ino` is included unchanged. Soil analogue input is GPIO34, DHT22 data GPIO18, I2C LCD SDA/SCL GPIO21/22, pump-driver signal GPIO25, onboard status LED GPIO2 and BOOT button GPIO0. The standalone firmware retains 30% pump start, 80% pump stop and the 10-second temporary manual override. See `ESP32_SENSOR_REFERENCE.md`. Never connect a pump directly to an ESP32 GPIO; use a properly rated driver and separate pump supply.

## Validation boundary

`validate_release.py` runs static/source checks, Python compilation, JavaScript syntax checks, CSS parsing, reference-file integrity, fallback sample consistency, 50-topic assistant lookups, account database migration checks and key firmware invariants. The local MobileNetV2 runtime is installed separately; this packaging environment does not contain the model weights or Transformers, so a full local inference test and actual camera/ESP32 test must be completed on the Windows PC after model installation.

This release is designed for a local Windows workstation, not public multi-tenant deployment. Public use requires hosted identity, HTTPS, secure storage, account recovery, backups, rate limits, organisation access control and security review.
