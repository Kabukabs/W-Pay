{{- define "wpay.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "wpay.labels" -}}
app.kubernetes.io/name: {{ include "wpay.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end -}}

{{/*
Renders an image reference. A per-image digest under image.digests takes
precedence over image.tag so deployments can pin immutable digests.
Expects a dict with "root" (the root context) and "key" (e.g. "api").
*/}}
{{- define "wpay.image" -}}
{{- $root := .root -}}
{{- $key := .key -}}
{{- $repository := printf "%s/wpay-%s" $root.Values.image.registry $key -}}
{{- $digests := $root.Values.image.digests | default dict -}}
{{- if and (hasKey $digests $key) (index $digests $key) -}}
{{- printf "%s@%s" $repository (index $digests $key) -}}
{{- else -}}
{{- printf "%s:%s" $repository $root.Values.image.tag -}}
{{- end -}}
{{- end -}}
