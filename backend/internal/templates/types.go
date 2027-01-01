package templates

import "errors"

var (
	ErrNotFound        = errors.New("template not found")
	ErrBuiltinTemplate = errors.New("builtin template cannot be deleted")
	ErrInvalidTemplate = errors.New("invalid template")
)

type Template struct {
	SchemaVersion int               `json:"schemaVersion"`
	ID            string            `json:"id"`
	Name          string            `json:"name"`
	Description   string            `json:"description,omitempty"`
	Category      string            `json:"category,omitempty"`
	Builtin       bool              `json:"builtin,omitempty"`
	Runtime       RuntimeConfig     `json:"runtime,omitempty"`
	Params        []TemplateParam   `json:"params,omitempty"`
	Env           map[string]string `json:"env,omitempty"`
	Drive         DriveConfig       `json:"drive,omitempty"`
	Snapshot      SnapshotConfig    `json:"snapshot,omitempty"`
	Lifecycle     LifecycleConfig   `json:"lifecycle"`
	Ports         []PortSpec        `json:"ports,omitempty"`
	Healthcheck   HealthcheckConfig `json:"healthcheck,omitempty"`
}

type RuntimeConfig struct {
	Accelerator       string `json:"accelerator,omitempty"`
	HighMem           bool   `json:"highMem"`
	SessionNamePrefix string `json:"sessionNamePrefix,omitempty"`
	RequireDrive      bool   `json:"requireDrive"`
	MountPath         string `json:"mountPath,omitempty"`
}

type TemplateParam struct {
	Key         string `json:"key"`
	Label       string `json:"label"`
	Type        string `json:"type"`
	Default     any    `json:"default,omitempty"`
	Required    bool   `json:"required,omitempty"`
	Description string `json:"description,omitempty"`
}

type DriveConfig struct {
	EnsureDirs []string           `json:"ensureDirs,omitempty"`
	Symlinks   []SymlinkSpec      `json:"symlinks,omitempty"`
	Files      []RenderedFileSpec `json:"files,omitempty"`
}

type SymlinkSpec struct {
	Target string `json:"target"`
	Link   string `json:"link"`
}

type RenderedFileSpec struct {
	Path    string `json:"path"`
	Content string `json:"content"`
}

type SnapshotConfig struct {
	Enabled                bool     `json:"enabled"`
	AutoSaveOnFirstInstall bool     `json:"autoSaveOnFirstInstall"`
	ArchiveDir             string   `json:"archiveDir,omitempty"`
	ArchivePrefix          string   `json:"archivePrefix,omitempty"`
	Paths                  []string `json:"paths,omitempty"`
	Excludes               []string `json:"excludes,omitempty"`
	FingerprintCmd         string   `json:"fingerprintCmd,omitempty"`
}

type LifecycleConfig struct {
	Workdir       string `json:"workdir,omitempty"`
	RunMode       string `json:"runMode,omitempty"`
	InstallScript string `json:"installScript,omitempty"`
	StartScript   string `json:"startScript"`
	StopScript    string `json:"stopScript,omitempty"`
}

type PortSpec struct {
	RemotePort  int    `json:"remotePort"`
	LocalPort   int    `json:"localPort"`
	BindAddress string `json:"bindAddress,omitempty"`
	Label       string `json:"label,omitempty"`
	Protocol    string `json:"protocol,omitempty"`
}

type HealthcheckConfig struct {
	Type        string `json:"type,omitempty"`
	URL         string `json:"url,omitempty"`
	Port        int    `json:"port,omitempty"`
	TimeoutSec  int    `json:"timeoutSec,omitempty"`
	IntervalSec int    `json:"intervalSec,omitempty"`
}
