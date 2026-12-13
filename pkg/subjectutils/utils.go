//Copyright (c) 2018, Oracle and/or its affiliates. All rights reserved.
//Licensed under the Universal Permissive License (UPL) Version 1.0 as shown at http://oss.oracle.com/licenses/upl.

package subjectutils

import adsapi "github.com/teramoby/speedle-plus/api/ads"

// EncodePrincipal encodes a principal as a string.
// Form: [idd=<IDD>:]<Type>:<Name>
func EncodePrincipal(principal *adsapi.Principal) string {
	if len(principal.IDD) != 0 {
		return "idd=" + principal.IDD + ":" + principal.Type + ":" + principal.Name
	}
	return principal.Type + ":" + principal.Name
}
