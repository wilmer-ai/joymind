$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/windows-signature.ps1"
$expected = 'A' * 40
$valid = @{Status='Valid'; SignerCertificate=@{Thumbprint=$expected}}
Assert-JoymindSignature $valid $expected
foreach ($case in @(
  @(@{Status='NotSigned'}, $expected),
  @(@{Status='NotTrusted'; SignerCertificate=@{Thumbprint=$expected}}, $expected),
  @($valid, ('B' * 40)),
  @($valid, '')
)) {
  try { Assert-JoymindSignature $case[0] $case[1] }
  catch { if ($_.Exception.Message -like 'Missing, invalid*') { continue }; throw }
  throw 'The signature check accepted an invalid case'
}
Write-Host 'Signature policy passed 5 cases'
