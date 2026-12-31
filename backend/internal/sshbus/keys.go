package sshbus

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/pem"
	"fmt"
	"os"
	"path/filepath"

	"golang.org/x/crypto/ssh"
)

func EnsureSSHKey(keyDir string) (string, string, ssh.Signer, error) {
	if home, err := os.UserHomeDir(); err == nil {
		for _, name := range []string{"id_ed25519", "id_ecdsa"} {
			privPath := filepath.Join(home, ".ssh", name)
			pubPath := privPath + ".pub"
			if signer, err := loadSigner(privPath); err == nil {
				if _, err := os.Stat(pubPath); err == nil {
					return privPath, pubPath, signer, nil
				}
			}
		}
	}

	if err := os.MkdirAll(keyDir, 0o700); err != nil {
		return "", "", nil, fmt.Errorf("create ssh key dir: %w", err)
	}
	privPath := filepath.Join(keyDir, "id_ed25519")
	pubPath := privPath + ".pub"
	if signer, err := loadSigner(privPath); err == nil {
		if _, err := os.Stat(pubPath); err == nil {
			return privPath, pubPath, signer, nil
		}
	}

	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return "", "", nil, fmt.Errorf("generate ed25519 key: %w", err)
	}
	privBlock, err := ssh.MarshalPrivateKey(priv, "colab-gui")
	if err != nil {
		return "", "", nil, err
	}
	if err := os.WriteFile(privPath, pem.EncodeToMemory(privBlock), 0o600); err != nil {
		return "", "", nil, err
	}
	sshPub, err := ssh.NewPublicKey(pub)
	if err != nil {
		return "", "", nil, err
	}
	if err := os.WriteFile(pubPath, ssh.MarshalAuthorizedKey(sshPub), 0o644); err != nil {
		return "", "", nil, err
	}
	signer, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		return "", "", nil, err
	}
	return privPath, pubPath, signer, nil
}

func loadSigner(privPath string) (ssh.Signer, error) {
	data, err := os.ReadFile(privPath)
	if err != nil {
		return nil, err
	}
	return ssh.ParsePrivateKey(data)
}
