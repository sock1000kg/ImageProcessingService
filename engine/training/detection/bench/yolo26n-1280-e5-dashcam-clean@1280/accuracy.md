# Detection Accuracy & Privacy Recall Report

- **Tool**: `engine`
- **Run Directory**: `engine/training/detection/bench/yolo26n-1280-e5-dashcam-clean@1280`
- **Operating Threshold**: `0.15`

## Overall Detection Metrics

| Class | Subset | GT Boxes | AP@0.5 | P (default) | R (default) | F1 (default) | Best Threshold | P (best) | R (best) | F1 (best) | Privacy Recall |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Face | wider | 39112 | 0.7486 | 0.7686 | 0.7356 | 0.7517 | 0.2639 | 0.8925 | 0.6859 | 0.7756 | **0.7719** |
| Plate | vn | 545 | 0.9787 | 0.9243 | 0.9633 | 0.9434 | 0.3777 | 0.9828 | 0.9431 | 0.9625 | **0.9633** |

## Face Detection by Size

| Size Bucket | GT Width (px) | GT Count | Recall (IoU>=0.5) | Privacy Recall (>=70% cov) |
| --- | --- | --- | --- | --- |
| Tiny | < 16 | 19153 | 0.5607 | 0.6218 |
| Small | 16–32 | 10244 | 0.8677 | 0.8856 |
| Medium | 32–96 | 7823 | 0.9363 | 0.9447 |
| Large | > 96 | 1892 | 0.9609 | 0.9625 |

## Face Detection by WIDER Attribute

| Attribute | Value | GT Count | Recall (IoU>=0.5) | Privacy Recall (>=70% cov) |
| --- | --- | --- | --- | --- |
| Blur | clear (0) | 5365 | 0.9377 | 0.9424 |
| Blur | normal blur (1) | 10378 | 0.9215 | 0.9391 |
| Blur | heavy blur (2) | 23369 | 0.6067 | 0.6586 |
| Expression | typical expression (0) | 38712 | 0.7337 | 0.7703 |
| Expression | exaggerate expression (1) | 400 | 0.9225 | 0.9300 |
| Illumination | normal illumination (0) | 36832 | 0.7303 | 0.7676 |
| Illumination | extreme illumination (1) | 2280 | 0.8215 | 0.8417 |
| Occlusion | no occlusion (0) | 23428 | 0.8707 | 0.8890 |
| Occlusion | partial occlusion (1) | 7097 | 0.6283 | 0.6807 |
| Occlusion | heavy occlusion (2) | 8587 | 0.4558 | 0.5279 |
| Pose | typical pose (0) | 37475 | 0.7388 | 0.7750 |
| Pose | atypical pose (1) | 1637 | 0.6634 | 0.7019 |

## Face Detection by Measured Sharpness

| Sharpness Bucket | Variance Range | GT Count | Recall (IoU>=0.5) | Privacy Recall (>=70% cov) |
| --- | --- | --- | --- | --- |
| Very blurry | < 25 | 25169 | 0.6299 | 0.6810 |
| Blurry | 25–100 | 6506 | 0.8973 | 0.9113 |
| Soft | 100–400 | 4806 | 0.9465 | 0.9542 |
| Sharp | ≥ 400 | 2631 | 0.9620 | 0.9639 |

