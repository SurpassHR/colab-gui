//go:build windows

package browserimport

import "errors"

func defaultPBKDF2Iterations() int { return 1 }

func getBrowserSafeStorageKey(browser string) (string, error) {
	return "", errors.New("Windows 暂不支持从系统浏览器导入 Cookie，请使用独立授权窗口或手动粘贴授权码")
}
