package deploy

import (
	"context"
	"errors"

	"github.com/xmsthc/colab-gui/backend/internal/ports"
	"github.com/xmsthc/colab-gui/backend/internal/sshbus"
)

var (
	ErrNotFound      = errors.New("deployment not found")
	ErrSessionBusy   = errors.New("session already has an active deployment")
	ErrSnapshotBusy  = errors.New("snapshot operation already in progress")
	ErrInvalidParams = errors.New("invalid deployment parameters")
)

type SSHProvider interface {
	GetClient(ctx context.Context, accountID, sessionName string) (sshbus.Client, error)
}

type MountController interface {
	StartMount(ctx context.Context, accountID, sessionName, mountPath string) (string, error)
}

type PortController interface {
	List(accountID, sessionName string) ports.SessionPorts
	Forward(ctx context.Context, accountID, sessionName string, req ports.ForwardReq) (ports.ForwardRule, error)
	Unforward(forwardID string) error
}

type DeployReq struct {
	TemplateID      string         `json:"templateId"`
	Params          map[string]any `json:"params,omitempty"`
	SkipSnapshot    bool           `json:"skipSnapshot,omitempty"`
	ReplaceExisting bool           `json:"replaceExisting,omitempty"`
}

type ForwardedPort struct {
	ID          string `json:"id"`
	RemotePort  int    `json:"remotePort"`
	LocalPort   int    `json:"localPort"`
	BindAddress string `json:"bindAddress"`
	Label       string `json:"label"`
	Protocol    string `json:"protocol"`
	LocalURL    string `json:"localUrl"`
	Owned       bool   `json:"owned"`
}

type PortError struct {
	RemotePort int    `json:"remotePort"`
	Label      string `json:"label,omitempty"`
	Error      string `json:"error"`
}

type Deployment struct {
	DeployID            string          `json:"deployId"`
	AccountID           string          `json:"accountId"`
	SessionName         string          `json:"sessionName"`
	TemplateID          string          `json:"templateId"`
	TemplateName        string          `json:"templateName"`
	RunMode             string          `json:"runMode"`
	Phase               string          `json:"phase"`
	Status              string          `json:"status"`
	Error               string          `json:"error,omitempty"`
	Warnings            []string        `json:"warnings,omitempty"`
	PortErrors          []PortError     `json:"portErrors,omitempty"`
	SnapshotEnabled     bool            `json:"snapshotEnabled"`
	Restored            bool            `json:"restored,omitempty"`
	SnapshotUsed        bool            `json:"snapshotUsed,omitempty"`
	SnapshotFingerprint string          `json:"snapshotFingerprint,omitempty"`
	SnapshotPath        string          `json:"snapshotPath,omitempty"`
	MountJobID          string          `json:"mountJobId,omitempty"`
	ForwardedPorts      []ForwardedPort `json:"forwardedPorts"`
	Params              map[string]any  `json:"params,omitempty"`
	UpdatedAt           string          `json:"updatedAt"`
}
