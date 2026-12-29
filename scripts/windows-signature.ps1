function Assert-JoymindSignature($signature, [string]$expected) {
  if ($signature.Status -ne 'Valid' -or $expected -notmatch '^[A-Fa-f0-9]{40}$' -or $signature.SignerCertificate.Thumbprint -ne $expected) {
    throw 'Missing, invalid or unexpected Windows publisher signature'
  }
}
