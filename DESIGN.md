---
name: Akashic Computer
description: A scholarly technical catalog for discovering open-weight models.
colors:
  paper: "#f7f5ee"
  ink: "#1c1a14"
  panel: "#fffdf8"
  panel-subtle: "#f2efe5"
  muted: "#6b6557"
  faint: "#746e60"
  line: "#ddd6c4"
  line-soft: "#eae4d4"
  verified: "#0b7554"
  verified-soft: "#e7f2ec"
  caution: "#7d580f"
  caution-soft: "#f5edd5"
  metadata: "#35639f"
  metadata-soft: "#e9eef6"
  alert: "#a04a35"
  alert-soft: "#f5e4de"
typography:
  display:
    fontFamily: "STIX Two Text, Georgia, serif"
    fontSize: "19px"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "normal"
  title:
    fontFamily: "STIX Two Text, Georgia, serif"
    fontSize: "15px"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "normal"
  familyTitle:
    fontFamily: "STIX Two Text, Georgia, serif"
    fontSize: "25px"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "normal"
  body:
    fontFamily: "IBM Plex Sans, Arial, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "normal"
  label:
    fontFamily: "IBM Plex Sans, Arial, sans-serif"
    fontSize: "11px"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "0.12em"
  data:
    fontFamily: "IBM Plex Mono, monospace"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: "normal"
rounded:
  xs: "4px"
  chip: "5px"
  control: "7px"
  panel: "10px"
  pill: "9999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "20px"
components:
  button-selected:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.control}"
    padding: "6px 12px"
  button-outline:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "6px 12px"
  filter-pill-selected:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.pill}"
    padding: "4px 12px"
  input:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "6px 10px"
  panel:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.panel}"
    padding: "14px 16px"
---
