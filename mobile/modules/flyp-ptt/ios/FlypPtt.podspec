Pod::Spec.new do |s|
  s.name           = 'FlypPtt'
  s.version        = '1.0.0'
  s.summary        = 'FLYP background walkie-talkie on iPhone: Apple Push to Talk channels.'
  s.description    = 'Joins a chat Push to Talk channel so a friend talking on walkie is heard while FLYP is closed.'
  s.license        = 'UNLICENSED'
  s.author         = 'FLYP'
  s.homepage       = 'https://flyp-sa.com'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks     = 'PushToTalk', 'AVFAudio', 'UIKit'
  s.source_files   = "**/*.{h,m,swift}"
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
