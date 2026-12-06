# Detection Accuracy & Privacy Recall Report

- **Tool**: `engine`
- **Run Directory**: `engine/training/detection/bench/yolo26s-1280-e5-dashcam-clean@1280`
- **Operating Threshold**: `0.15`

## Overall Detection Metrics

| Class | Subset | GT Boxes | AP@0.5 | P (default) | R (default) | F1 (default) | Best Threshold | P (best) | R (best) | F1 (best) | Privacy Recall |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Face | wider | 39112 | 0.7730 | 0.8058 | 0.7554 | 0.7798 | 0.2416 | 0.8896 | 0.7213 | 0.7967 | **0.7870** |
| Plate | vn | 545 | 0.9704 | 0.9490 | 0.9560 | 0.9525 | 0.1934 | 0.9683 | 0.9523 | 0.9602 | **0.9560** |

## Face Detection by Size

| Size Bucket | GT Width (px) | GT Count | Recall (IoU>=0.5) | Privacy Recall (>=70% cov) |
| --- | --- | --- | --- | --- |
| Tiny | < 16 | 19153 | 0.5866 | 0.6403 |
| Small | 16–32 | 10244 | 0.8852 | 0.9000 |
| Medium | 32–96 | 7823 | 0.9484 | 0.9549 |
| Large | > 96 | 1892 | 0.9641 | 0.9667 |

## Face Detection by WIDER Attribute

| Attribute | Value | GT Count | Recall (IoU>=0.5) | Privacy Recall (>=70% cov) |
| --- | --- | --- | --- | --- |
| Blur | clear (0) | 5365 | 0.9448 | 0.9502 |
| Blur | normal blur (1) | 10378 | 0.9396 | 0.9525 |
| Blur | heavy blur (2) | 23369 | 0.6302 | 0.6761 |
| Expression | typical expression (0) | 38712 | 0.7536 | 0.7854 |
| Expression | exaggerate expression (1) | 400 | 0.9325 | 0.9450 |
| Illumination | normal illumination (0) | 36832 | 0.7498 | 0.7823 |
| Illumination | extreme illumination (1) | 2280 | 0.8469 | 0.8632 |
| Occlusion | no occlusion (0) | 23428 | 0.8838 | 0.8984 |
| Occlusion | partial occlusion (1) | 7097 | 0.6565 | 0.7011 |
| Occlusion | heavy occlusion (2) | 8587 | 0.4870 | 0.5543 |
| Pose | typical pose (0) | 37475 | 0.7575 | 0.7890 |
| Pose | atypical pose (1) | 1637 | 0.7080 | 0.7416 |

## Face Detection by Measured Sharpness

| Sharpness Bucket | Variance Range | GT Count | Recall (IoU>=0.5) | Privacy Recall (>=70% cov) |
| --- | --- | --- | --- | --- |
| Very blurry | < 25 | 25169 | 0.6543 | 0.6989 |
| Blurry | 25–100 | 6506 | 0.9141 | 0.9264 |
| Soft | 100–400 | 4806 | 0.9561 | 0.9621 |
| Sharp | ≥ 400 | 2631 | 0.9643 | 0.9662 |

